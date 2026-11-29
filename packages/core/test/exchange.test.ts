/**
 * Export and import, the rules of the exchange format and the publisher's switch in core. The same
 * through the MCP server and the API is tested in apps/web/src/mcp/mcp.test.ts. Everything runs
 * through the services as hub_app.
 */
import { randomUUID } from 'node:crypto';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaybookError, type Actor } from '@playbook/contracts';
import { readCommit } from '@playbook/vcs';
import { withActor } from '@playbook/db';
import {
  checkOutsideToolAccess,
  createRelease,
  exportArchive,
  exportRepository,
  getDraft,
  importRepository,
  listEntries,
  readUpload,
  saveVersion,
  setVisibility,
  updateRepository,
  type RepositoryExport,
} from '../src/index.js';
import {
  createRepositoryHarness,
  principle,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});

afterAll(async () => {
  await h.close();
});

async function playbookError(promise: Promise<unknown>): Promise<PlaybookError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlaybookError) return error;
    throw error;
  }
  throw new Error('Expected a PlaybookError');
}

function zipOf(files: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([p, t]) => [p, strToU8(t)])));
}

function filesOf(exported: RepositoryExport): Record<string, string> {
  return Object.fromEntries(exported.files.map((f) => [f.path, f.text]));
}

/** The tree identity of a version, as the actor reads it. */
async function treeOf(actor: Actor, repositoryId: string, versionId: string): Promise<string> {
  return withActor(h.db, actor, async (tx) => (await readCommit(tx, repositoryId, versionId)).tree);
}

const awkward = [
  'Line one\n\nLine two with trailing spaces   \n',
  '  leading spaces, a colon: and a # hash',
  '- looks like a list\n> and a quote\n\n```\ncode: true\n```',
  'yes',
  '0123',
  '',
];

/** A playbook with every kind of value the format carries, released as 1.0. */
async function richPlaybook() {
  const repo = await h.newRepository(h.org.editor, { name: 'Supplier onboarding' });
  const processId = randomUUID();
  const stepId = randomUUID();
  const written = await h.write(h.org.editor, repo.id, [
    {
      entryId: processId,
      typeId: 'hub.process',
      data: {
        name: 'Onboard a supplier',
        objective: 'Every supplier is **checked** before the first order.\n\n1. Ask\n2. Check',
        frequency: 'ad-hoc',
      },
      provenance: {
        basis: 'industry-knowledge',
        sources: [
          {
            kind: 'external',
            title: 'Supplier risk survey 2026',
            url: 'https://example.org/survey',
          },
        ],
      },
    },
    {
      entryId: stepId,
      typeId: 'hub.step',
      data: {
        name: 'Check references',
        instructions: awkward[2],
        process: { entryId: processId },
        typicalDuration: { value: 2.5, unit: 'day' },
        responsibleRole: awkward[1],
      },
    },
    ...awkward.slice(0, 5).map((text, i) => ({
      typeId: 'hub.principle',
      data: {
        name: `Principle ${i}: ${text.slice(0, 10).trim() || 'blank'}`,
        statement: text || 'x',
        rationale: awkward[(i + 1) % awkward.length]! || 'y',
      },
    })),
    {
      typeId: 'hub.principle',
      data: { name: 'Carriage\rreturn', statement: 'Has a\r\ncarriage return.' },
    },
  ]);
  const release = await createRelease(h.db, h.org.approver, {
    repositoryId: repo.id,
    version: '1.0',
    notes: 'First.',
  });
  return { repo, release, processId, stepId, written };
}

describe('export then import gives an identical tree identity', () => {
  it('export then import gives an identical tree identity', async () => {
    const { repo, release } = await richPlaybook();
    const exported = await exportRepository(h.db, h.org.viewer, {
      repositoryId: repo.id,
      at: '1.0',
    });
    const releaseTree = await treeOf(h.org.editor, repo.id, release.commitId);
    expect(exported.manifest).toMatchObject({
      version: release.commitId,
      tree: releaseTree,
      release: '1.0',
      entries: 8,
    });
    const files = filesOf(exported);
    expect(Object.keys(files).filter((p) => p.startsWith('entries/'))).toHaveLength(8);
    // Rich text is written as Markdown below the header, the rest in the header.
    const process = Object.entries(files).find(([p]) => p.startsWith('entries/hub.process/'))![1];
    expect(process).toMatch(/^---\nformat: hub-entry-v1\nid: /);
    expect(process).toContain(
      '<!-- hub:field objective -->\nEvery supplier is **checked** before the first order.\n\n1. Ask\n2. Check\n<!-- hub:end objective -->',
    );
    expect(process).toContain('basis: industry-knowledge');
    expect(process).toContain('title: Supplier risk survey 2026');

    // Into a new, empty repository of another... of the same company: the saved draft is the
    // release.
    const archive = exportArchive(exported);
    const copy = await h.newRepository(h.org.editor, { name: 'Supplier onboarding copy' });
    const imported = await importRepository(h.db, h.org.editor, {
      repositoryId: copy.id,
      bytes: archive,
      fileName: exported.fileName,
    });
    expect(imported).toMatchObject({ entries: 8, treeId: releaseTree, sameAsExport: true });
    expect(imported.draft.pendingChanges).toHaveLength(8);
    expect(imported.draft.pendingChanges.every((c) => c.change === 'added')).toBe(true);
    const saved = await saveVersion(h.db, h.org.editor, {
      repositoryId: copy.id,
      draftId: imported.draft.id,
      message: 'Imported',
    });
    expect(await treeOf(h.org.editor, copy.id, saved.version.id)).toBe(releaseTree);

    // Back into the source after the main version moved on: the draft comes back to the release.
    await h.write(h.org.editor, repo.id, [principle('Added after the release')]);
    const again = await importRepository(h.db, h.org.editor, {
      repositoryId: repo.id,
      bytes: archive,
    });
    expect(again.treeId).toBe(releaseTree);
    expect(again.draft.pendingChanges).toEqual([
      expect.objectContaining({ change: 'removed', title: 'Added after the release' }),
    ]);
    const back = await saveVersion(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: again.draft.id,
      message: 'Back to 1.0',
    });
    expect(await treeOf(h.org.editor, repo.id, back.version.id)).toBe(releaseTree);

    // Exporting the import again gives the same entry files.
    const reexported = await exportRepository(h.db, h.org.editor, {
      repositoryId: copy.id,
      at: `draft:${imported.draft.id}`,
    });
    const entriesOnly = (f: Record<string, string>) =>
      Object.fromEntries(Object.entries(f).filter(([p]) => p.startsWith('entries/')));
    expect(entriesOnly(filesOf(reexported))).toEqual(entriesOnly(files));
  });
});

describe('an invalid imported file is rejected with file and field', () => {
  it('an invalid imported file is rejected with file and field', async () => {
    const repo = await h.newRepository(h.org.editor, { name: 'Import checks' });
    const good = `---\nformat: hub-entry-v1\nid: ${randomUUID()}\ntype: hub.principle\ndata:\n  name: Fine\n---\n\n<!-- hub:field statement -->\nA fine statement.\n<!-- hub:end statement -->\n`;
    const missing = `---\ntype: hub.principle\ndata:\n  name: No statement\n---\n# No statement\n`;
    const wrongType = `---\ntype: hub.step\ntypeVersion: 1\ndata:\n  name: Bad duration\n  instructions: Do it.\n  typicalDuration:\n    value: 2\n    unit: parsec\n---\n`;
    const badHeader = `---\ntype: hub.principle\ndata: [unclosed\n---\n`;
    const noHeader = '# Just a heading\n';
    const unknownKind = `---\ntype: acme.nothing\ndata: {}\n---\n`;
    const extra = `---\ntype: hub.principle\ncolour: blue\nbasis: rumour\ndata:\n  name: Extra\n  statement: Fine.\n---\n`;
    const archive = zipOf({
      'export/hub.yaml': 'format: hub-export-v1\n',
      'export/entries/hub.principle/good.md': good,
      'export/entries/hub.principle/missing.md': missing,
      'export/entries/hub.step/wrong-unit.md': wrongType,
      'export/entries/hub.principle/bad-header.md': badHeader,
      'export/entries/no-header.md': noHeader,
      'export/entries/unknown.md': unknownKind,
      'export/entries/extra.md': extra,
      'export/picture.png': 'not really',
    });
    const error = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: archive,
        fileName: 'export.zip',
      }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    const issues = error.details!.issues!;
    const at = (path: string) => `/files/${path.replace(/\//g, '~1')}`;
    // Problems found reading the files come first, all of them together.
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: `${at('entries/hub.principle/bad-header.md')}`,
          code: 'invalid-format',
          message: expect.stringMatching(
            /^entries\/hub\.principle\/bad-header\.md: The header could not be read/,
          ),
        }),
        expect.objectContaining({ field: at('entries/no-header.md'), code: 'invalid-format' }),
        expect.objectContaining({
          field: `${at('entries/extra.md')}/colour`,
          code: 'unknown-field',
        }),
        expect.objectContaining({
          field: `${at('entries/extra.md')}/basis`,
          code: 'not-an-option',
        }),
        expect.objectContaining({ field: at('picture.png'), code: 'invalid' }),
      ]),
    );
    expect(issues.every((i) => i.field.startsWith('/files/') && i.message.includes(': '))).toBe(
      true,
    );

    // With the files readable, each entry is checked against its type, by file and field.
    const second = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: zipOf({
          'export/entries/hub.principle/good.md': good,
          'export/entries/hub.principle/missing.md': missing,
          'export/entries/hub.step/wrong-unit.md': wrongType,
          'export/entries/unknown.md': unknownKind,
        }),
      }),
    );
    expect(second.details!.issues).toEqual([
      expect.objectContaining({
        field: `${at('entries/unknown.md')}/type`,
        code: 'invalid',
        message: expect.stringContaining('entries/unknown.md: '),
      }),
    ]);
    const third = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: zipOf({
          'export/entries/hub.principle/good.md': good,
          'export/entries/hub.principle/missing.md': missing,
          'export/entries/hub.step/wrong-unit.md': wrongType,
        }),
      }),
    );
    expect(third.code).toBe('VALIDATION_FAILED');
    expect(third.details!.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: `${at('entries/hub.principle/missing.md')}/data/statement`,
          code: 'required',
          message: expect.stringMatching(/^entries\/hub\.principle\/missing\.md: /),
        }),
        expect.objectContaining({
          field: `${at('entries/hub.step/wrong-unit.md')}/data/typicalDuration/unit`,
          code: 'unknown-unit',
          message: expect.stringMatching(/^entries\/hub\.step\/wrong-unit\.md: /),
        }),
      ]),
    );
    // Nothing was stored: no draft was started.
    const listed = await listEntries(h.db, h.org.editor, { repositoryId: repo.id });
    expect(listed.entries).toEqual([]);
    const drafts = await h.owner.query(
      `select count(*)::int as n from refs where repository_id = $1 and kind = 'draft'`,
      [repo.id],
    );
    expect(drafts.rows[0].n).toBe(0);
  });
});

describe('exchange rules', () => {
  it('outsiders export releases only, with only outside sources; the switch refuses export and outside tools', async () => {
    const { repo, release } = await richPlaybook();
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    await h.write(h.org.editor, repo.id, [principle('Not released yet')]);
    const outside = await exportRepository(h.db, h.outside.viewer, { repositoryId: repo.id });
    expect(outside.manifest.version).toBe(release.commitId);
    expect(outside.files.some((f) => f.text.includes('Not released yet'))).toBe(false);
    const process = outside.files.find((f) => f.path.startsWith('entries/hub.process/'))!;
    expect(process.text).toContain('kind: external');
    // Unreleased versions stay inside the organisation.
    const main = await exportRepository(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(main.files.some((f) => f.text.includes('Not released yet'))).toBe(true);
    expect(
      (
        await playbookError(
          exportRepository(h.db, h.outside.viewer, {
            repositoryId: repo.id,
            at: main.manifest.version,
          }),
        )
      ).code,
    ).toBe('NOT_FOUND');

    expect(await checkOutsideToolAccess(h.db, h.outside.viewer, { repositoryId: repo.id })).toEqual(
      { repositoryId: repo.id, allowed: true },
    );
    await updateRepository(h.db, h.org.owner, {
      repositoryId: repo.id,
      allowExportAndAgents: false,
    });
    for (const actor of [h.outside.viewer, h.org.owner, h.org.viewer]) {
      expect(
        (await playbookError(exportRepository(h.db, actor, { repositoryId: repo.id }))).code,
      ).toBe('EXPORT_DISABLED');
      expect(
        (await playbookError(checkOutsideToolAccess(h.db, actor, { repositoryId: repo.id }))).code,
      ).toBe('EXPORT_DISABLED');
    }
    // Private repositories of another company are not found, switch or not.
    const hidden = await h.newRepository(h.org.editor, { name: 'Hidden' });
    expect(
      (await playbookError(exportRepository(h.db, h.outside.owner, { repositoryId: hidden.id })))
        .code,
    ).toBe('NOT_FOUND');
    expect(
      (
        await playbookError(
          checkOutsideToolAccess(h.db, h.outside.owner, { repositoryId: hidden.id }),
        )
      ).code,
    ).toBe('NOT_FOUND');
    expect(
      (await playbookError(checkOutsideToolAccess(h.db, h.outside.owner, { brainOf: h.org.id })))
        .code,
    ).toBe('NOT_FOUND');
    // Refusals are audited.
    const rows = await h.auditRows({ action: 'repo.export', actorId: h.outside.viewer.id });
    expect(rows.some((r) => r.result !== 'allowed')).toBe(true);
  });

  it('imports into a draft the person owns, never into another company, and a single entry file', async () => {
    const repo = await h.newRepository(h.org.editor, { name: 'Single file' });
    const agent = await h.agentFor(h.org.editor);
    const file = `---\ntype: hub.principle\ndata:\n  name: From one file\n  statement: Written by hand.\n---\n`;
    const imported = await importRepository(h.db, agent, {
      repositoryId: repo.id,
      bytes: strToU8(file),
      fileName: 'principle.md',
    });
    expect(imported.entries).toBe(1);
    expect(imported.draft.ownerUserId).toBe(h.org.editor.id);
    expect(imported.sameAsExport).toBeUndefined();
    const draft = await getDraft(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: imported.draft.id,
    });
    expect(draft.entries.map((e) => e.title)).toEqual(['From one file']);
    expect(imported.provenance).toEqual([
      expect.objectContaining({ basis: 'expert-knowledge', ai: 'none' }),
    ]);
    // A viewer cannot import; another company's repository is not found.
    expect(
      (
        await playbookError(
          importRepository(h.db, h.org.viewer, {
            repositoryId: repo.id,
            bytes: strToU8(file),
            fileName: 'p.md',
          }),
        )
      ).code,
    ).toBe('FORBIDDEN');
    expect(
      (
        await playbookError(
          importRepository(h.db, h.outside.owner, {
            repositoryId: repo.id,
            bytes: strToU8(file),
            fileName: 'p.md',
          }),
        )
      ).code,
    ).toBe('NOT_FOUND');
    // Not an export at all.
    const notZip = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: strToU8('hello'),
        fileName: 'notes.txt',
      }),
    );
    expect(notZip.details?.issues?.[0]).toMatchObject({ field: '/file', code: 'invalid-format' });
    // Two files with one id.
    const id = randomUUID();
    const twice = `---\nid: ${id}\ntype: hub.principle\ndata:\n  name: Twice\n  statement: Twice.\n---\n`;
    const duplicate = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: zipOf({ 'a.md': twice, 'b.md': twice }),
      }),
    );
    expect(duplicate.details?.issues).toEqual([
      expect.objectContaining({ field: '/files/b.md/id', code: 'not-unique' }),
    ]);
  });

  it('company information is imported only into a private repository', async () => {
    const repo = await h.newRepository(h.org.editor, { name: 'Public import' });
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    const note = `---\ntype: hub.private-note\ndata:\n  name: Our margins\n  about:\n    entryId: ${randomUUID()}\n  body: Confidential.\n---\n`;
    const error = await playbookError(
      importRepository(h.db, h.org.editor, {
        repositoryId: repo.id,
        bytes: zipOf({ 'note.md': note }),
      }),
    );
    expect(['VISIBILITY_NOT_ALLOWED', 'VALIDATION_FAILED']).toContain(error.code);
    expect(JSON.stringify(error.toJSON())).toContain('note.md');
  });

  it('archives too large or too many are refused before they are unpacked', () => {
    const big = new Uint8Array(26 * 1024 * 1024);
    expect(() => readUpload(big, 'big.zip')).toThrow(PlaybookError);
    const files = Object.fromEntries(
      Array.from({ length: 5001 }, (_, i) => [`e/${i}.md`, strToU8('x')]),
    );
    expect(() => readUpload(zipSync(files), 'many.zip')).toThrow(/more than 5000 files/);
    // The archive's single top-level folder is taken off, and clutter is passed over.
    const read = readUpload(
      zipOf({
        'top/hub.yaml': 'a',
        'top/entries/x.md': 'b',
        '__MACOSX/top/._x.md': 'c',
        'top/.DS_Store': 'd',
      }),
    );
    expect(read.map((f) => f.path)).toEqual(['entries/x.md', 'hub.yaml']);
    expect(Object.keys(unzipSync(zipOf({ 'a/b.md': 'x' })))).toEqual(['a/b.md']);
  });
});
