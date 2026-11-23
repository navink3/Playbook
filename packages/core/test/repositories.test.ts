/**
 * WP-08 acceptance tests: the repository service end to end, against real PostgreSQL as hub_app.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBannedTerms, type Actor, type ValidationIssue } from '@hub/contracts';
import { loadTypeExamples } from '@hub/contracts/data';
import { loadRegistry, registerType, validateEntry } from '@hub/ontology';
import {
  addShare,
  compareRepositoryVersions,
  createDraft,
  createRelease,
  getDraft,
  getEntry,
  getRelease,
  getRepository,
  getVersion,
  listContributors,
  listDrafts,
  listEntries,
  listReleases,
  listVersions,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  setVisibility,
  updateRelease,
  updateRepository,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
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
  await h?.close();
});

const STATED = {
  basis: 'assumption' as const,
  sources: [
    { kind: 'person' as const, userId: 'stated-in-test', statedAt: '2026-11-23T00:00:00Z' },
  ],
};

const dataOf = (entries: { id: string; data: Record<string, unknown> }[]) =>
  Object.fromEntries(entries.map((e) => [e.id, e.data]));

describe('repository service', () => {
  it('acceptance 1: an invalid entry is rejected through the service with the ontology error and field', async () => {
    const knowledge = await h.newRepository(h.org.owner, { name: 'Examples' });
    const brain = await h.newRepository(h.org.owner, { name: 'Company Brain', kind: 'brain' });
    const registry = await loadRegistry(h.db, h.org.owner);
    const drafts = new Map<string, string>();
    for (const repository of [knowledge, brain])
      drafts.set(
        repository.id,
        (await createDraft(h.db, h.org.owner, { repositoryId: repository.id })).id,
      );
    let checked = 0;
    for (const example of loadTypeExamples()) {
      const def = registry.getType({ id: example.typeId, version: example.typeVersion })!;
      const repository = def.allowedIn.includes('knowledge') ? knowledge : brain;
      const draft = { id: drafts.get(repository.id)! };
      for (const invalid of example.invalid) {
        const entryId = randomUUID();
        const error = await expectHubError(
          putDraftEntry(h.db, h.org.owner, {
            repositoryId: repository.id,
            draftId: draft.id,
            entryId,
            entry: { typeId: example.typeId, typeVersion: example.typeVersion, data: invalid.data },
            // A Company Brain entry needs an explicit basis and source (D-02); given here so only
            // the entry's own problems are reported.
            ...(repository === brain ? { provenance: STATED } : {}),
          }),
          'VALIDATION_FAILED',
        );
        const issues = error.details?.issues as ValidationIssue[];
        // Exactly the ontology's issues for this entry, in the same draft (nothing else resolves).
        const expected = await validateEntry(
          registry,
          { id: example.typeId, version: example.typeVersion },
          invalid.data,
          {
            resolveEntry: (id) =>
              id === entryId ? { typeId: example.typeId, typeVersion: example.typeVersion } : null,
          },
        );
        // Then, for a company-private entry only, what it links to that does not exist in the
        // organisation (change request 012: link checks in every repository).
        expect(issues.slice(0, expected.length), invalid.description).toEqual(expected);
        for (const extra of issues.slice(expected.length)) {
          expect(def.sharingClass, invalid.description).toBe('company-private');
          expect(extra.code, invalid.description).toBe('invalid-reference');
        }
        expect(issues, invalid.description).toContainEqual(
          expect.objectContaining({ field: invalid.expect.path, code: invalid.expect.code }),
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(36);
    // Nothing was stored in either draft.
    for (const [repositoryId, draftId] of drafts)
      expect((await getDraft(h.db, h.org.owner, { repositoryId, draftId })).pendingChanges).toEqual(
        [],
      );
  }, 120_000);

  it('acceptance 2: a release cannot change, and a new release needs a higher number', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Release rules' });
    const first = await h.write(h.org.editor, repo.id, [principle('Cash before profit')]);
    const release = await createRelease(h.db, h.org.approver, {
      repositoryId: repo.id,
      version: '1.0',
      notes: 'First release',
    });
    expect(release).toMatchObject({
      version: '1.0',
      commitId: first.version.id,
      notes: 'First release',
    });

    for (const version of ['1.0', '1.0.0', '0.9', '0.10.5'])
      await expectHubError(
        createRelease(h.db, h.org.approver, { repositoryId: repo.id, version }),
        'RELEASE_VERSION_NOT_HIGHER',
      );
    await expectHubError(
      createRelease(h.db, h.org.approver, { repositoryId: repo.id, version: 'version two' }),
      'VALIDATION_FAILED',
    );
    for (const change of [
      { notes: 'Rewritten' },
      { version: '1.5' },
      { versionId: 'a'.repeat(64) },
    ])
      await expectHubError(
        updateRelease(h.db, h.org.owner, { repositoryId: repo.id, release: '1.0', ...change }),
        'RELEASE_IMMUTABLE',
      );

    // The main version moves on; the release still reads back exactly as published.
    const second = await h.write(h.org.editor, repo.id, [principle('Price for value')]);
    const again = await getRelease(h.db, h.org.owner, {
      repositoryId: repo.id,
      release: release.id,
    });
    expect(again).toEqual(release);
    const atRelease = await listEntries(h.db, h.org.owner, { repositoryId: repo.id, at: '1.0' });
    expect(atRelease.versionId).toBe(first.version.id);
    expect(atRelease.entries.map((e) => e.title)).toEqual(['Cash before profit']);

    const next = await createRelease(h.db, h.org.approver, {
      repositoryId: repo.id,
      version: '1.0.1',
    });
    expect(next.commitId).toBe(second.version.id);
    const releases = await listReleases(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(releases.map((r) => r.version)).toEqual(['1.0.1', '1.0']);
  });

  it('acceptance 3: any past version reads back exactly, and compare returns plain-language changes', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Many versions' });
    const expected: { versionId: string; data: Record<string, Record<string, unknown>> }[] = [];
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const steps: { entryId: string; typeId: string; data: Record<string, unknown> }[][] = [
      [{ entryId: ids[0]!, ...principle('Cash before profit') }],
      [{ entryId: ids[1]!, ...principle('Price for value') }],
      [{ entryId: ids[0]!, ...principle('Cash before profit', 'Fix the cash cycle first.') }],
      [
        {
          entryId: ids[2]!,
          typeId: 'hub.term',
          data: { name: 'Days sales outstanding', definition: 'How long customers take to pay.' },
        },
      ],
      [{ entryId: ids[1]!, ...principle('Price for value, always') }],
    ];
    let state: Record<string, Record<string, unknown>> = {};
    for (const [i, step] of steps.entries()) {
      const out = await h.write(h.org.editor, repo.id, step, `Version ${i + 1}`);
      state = { ...state, ...Object.fromEntries(step.map((s) => [s.entryId, s.data])) };
      expected.push({ versionId: out.version.id, data: structuredClone(state) });
    }
    // Remove one entry in a last version.
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    await removeDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId: ids[2]!,
    });
    await saveVersion(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      message: 'Removed the term',
    });
    const last = await publishDraft(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
    });
    const { [ids[2]!]: _removed, ...withoutTerm } = state;
    expected.push({ versionId: last.version.id, data: withoutTerm });

    for (const v of expected) {
      const version = await getVersion(h.db, h.org.viewer, {
        repositoryId: repo.id,
        versionId: v.versionId,
      });
      expect(dataOf(version.entries)).toEqual(v.data);
      const entries = await listEntries(h.db, h.org.viewer, {
        repositoryId: repo.id,
        at: v.versionId,
      });
      expect(dataOf(entries.entries)).toEqual(v.data);
    }

    const comparison = await compareRepositoryVersions(h.db, h.org.viewer, {
      repositoryId: repo.id,
      from: expected[0]!.versionId,
      to: expected.at(-1)!.versionId,
    });
    expect(comparison.summary).toEqual([
      'Added "Price for value, always" (Principle).',
      'Changed "Cash before profit" (Principle): Principle.',
    ]);
    const removal = await compareRepositoryVersions(h.db, h.org.viewer, {
      repositoryId: repo.id,
      from: expected.at(-2)!.versionId,
      to: 'main',
    });
    expect(removal.summary).toEqual(['Removed "Days sales outstanding" (Term).']);
    for (const line of [...comparison.summary, ...removal.summary])
      expect(findBannedTerms(line)).toEqual([]);

    const history = await listVersions(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(history.map((v) => v.id)).toEqual(
      [...expected]
        .reverse()
        .map((v) => v.versionId)
        .concat(history.at(-1)!.id),
    );
    expect(history.at(-1)!.kind).toBe('initial');
  });

  it('acceptance 4: with the review rule on, a direct change to the main version is refused for every actor', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Reviewed' });
    await h.write(h.org.editor, repo.id, [principle('Before review')]);
    await updateRepository(h.db, h.org.admin, { repositoryId: repo.id, reviewRequired: true });
    const agent = await h.agentFor(h.org.owner, 'owner');
    const actors: Actor[] = [
      h.org.owner,
      h.org.admin,
      h.org.approver,
      h.org.editor,
      h.org.viewer,
      agent,
    ];
    const before = await listEntries(h.db, h.org.owner, { repositoryId: repo.id });

    for (const actor of actors) {
      const writer = actor === h.org.viewer ? h.org.editor : actor;
      const draft = await createDraft(h.db, writer, { repositoryId: repo.id });
      await putDraftEntry(h.db, writer, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: principle(`Change by ${actor.id}`),
      });
      await saveVersion(h.db, writer, {
        repositoryId: repo.id,
        draftId: draft.id,
        message: 'Proposed',
      });
      await expectHubError(
        publishDraft(h.db, actor, { repositoryId: repo.id, draftId: draft.id }),
        'REVIEW_REQUIRED',
      );
    }
    const after = await listEntries(h.db, h.org.owner, { repositoryId: repo.id });
    expect(after).toEqual(before);
    const audit = await h.auditRows({ action: 'version.save-to-main' });
    expect(
      audit.filter((r) => (r.details as { code?: string }).code === 'REVIEW_REQUIRED'),
    ).toHaveLength(actors.length);
  });

  it('acceptance 5: the contributor list matches the authors in history', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Many hands' });
    const agent = await h.agentFor(h.org.editor);
    const owner = await h.write(h.org.owner, repo.id, [principle('One')]);
    await h.write(h.org.editor, repo.id, [principle('Two')]);
    // The agent writes a draft; its person saves it to the main version.
    const draft = await createDraft(h.db, agent, { repositoryId: repo.id });
    await putDraftEntry(h.db, agent, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId: owner.entryIds[0]!,
      entry: principle('One, improved'),
    });
    await saveVersion(h.db, agent, {
      repositoryId: repo.id,
      draftId: draft.id,
      message: 'Agent edit',
    });
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id });
    await h.write(h.org.approver, repo.id, [principle('Three')]);
    await h.write(h.org.editor, repo.id, [principle('Four')]);

    const history = await listVersions(h.db, h.org.viewer, { repositoryId: repo.id, mode: 'full' });
    const keyOf = (a: Actor) => `${a.kind}|${a.id}|${a.orgId}|${a.onBehalfOf ?? ''}`;
    const authors = new Map<string, number>();
    for (const v of history.filter((v) => v.kind !== 'initial')) {
      const key = keyOf(v.author);
      authors.set(key, (authors.get(key) ?? 0) + 1);
    }
    const contributors = await listContributors(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(new Map(contributors.map((c) => [keyOf(c.actor), c.versions]))).toEqual(authors);
    expect(contributors.map((c) => c.actor.id).sort()).toEqual(
      [h.org.owner.id, h.org.editor.id, agent.id, h.org.approver.id].sort(),
    );
    expect(contributors.find((c) => c.actor.id === agent.id)!.actor.onBehalfOf).toBe(
      h.org.editor.id,
    );

    const entry = await getEntry(h.db, h.org.viewer, {
      repositoryId: repo.id,
      entryId: owner.entryIds[0]!,
    });
    expect(entry.authorship).toMatchObject({
      createdBy: { id: h.org.owner.id },
      contributors: [{ actor: { kind: 'agent', id: agent.id, onBehalfOf: h.org.editor.id } }],
    });
  });

  it('acceptance 6: a new entry type published as data can be used in a repository at once', async () => {
    const definition = {
      id: 'acme.pricing-tier',
      version: 1,
      label: 'Pricing tier',
      pluralLabel: 'Pricing tiers',
      description: 'A price point and who it is for.',
      category: 'knowledge',
      sharingClass: 'knowledge',
      allowedIn: ['knowledge'],
      titleField: 'name',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true },
        {
          key: 'price',
          label: 'Monthly price',
          kind: 'quantity',
          dimension: 'currency',
          required: true,
        },
      ],
    };
    await registerType(h.db, h.operator.owner, definition);

    const repo = await h.newRepository(h.org.owner, { name: 'Tiers' });
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    const error = await expectHubError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: {
          typeId: 'acme.pricing-tier',
          data: { name: 'Starter', price: { value: 29, unit: 'kg' } },
        },
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toContainEqual(
      expect.objectContaining({ field: '/price/unit', code: 'unknown-unit' }),
    );
    const put = await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entry: {
        typeId: 'acme.pricing-tier',
        data: { name: 'Starter', price: { value: 29, unit: 'GBP' } },
      },
    });
    expect(put.entry).toMatchObject({
      typeId: 'acme.pricing-tier',
      typeVersion: 1,
      title: 'Starter',
    });
    await saveVersion(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      message: 'Tiers',
    });
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id });
    const entries = await listEntries(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(entries.entries.map((e) => e.typeId)).toEqual(['acme.pricing-tier']);
  });

  it('acceptance 7: outsiders read the released version and nothing unreleased; company-private entries block publishing and sharing', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Public playbook' });
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    const releasedFile = await h.createFile(h.org.id, h.org.editor.id);
    const laterFile = await h.createFile(h.org.id, h.org.editor.id);
    const attach = (fileId: string) => ({
      fileId,
      name: 'Guide.pdf',
      mediaType: 'application/pdf',
    });

    const v1 = await h.write(h.org.editor, repo.id, [
      principle('Cash before profit'),
      {
        typeId: 'hub.document',
        data: { name: 'Guide', body: 'Read me.', attachments: [attach(releasedFile)] },
      },
    ]);
    // A visible repository with no release shows its name and description only.
    const outsider = h.outside.viewer;
    expect((await getRepository(h.db, outsider, { repositoryId: repo.id })).name).toBe(
      'Public playbook',
    );
    await expectHubError(listEntries(h.db, outsider, { repositoryId: repo.id }), 'NOT_FOUND');
    await expectHubError(
      getVersion(h.db, outsider, { repositoryId: repo.id, versionId: v1.version.id }),
      'NOT_FOUND',
    );

    const release = await createRelease(h.db, h.org.owner, {
      repositoryId: repo.id,
      version: '1.0',
    });
    const v2 = await h.write(h.org.editor, repo.id, [
      principle('Unreleased idea'),
      {
        typeId: 'hub.document',
        data: { name: 'Draft guide', body: 'Not yet.', attachments: [attach(laterFile)] },
      },
    ]);
    const openDraft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: openDraft.id,
      entry: principle('Secret'),
    });

    const seen = await listEntries(h.db, outsider, { repositoryId: repo.id });
    expect(seen.versionId).toBe(release.commitId);
    expect(seen.entries.map((e) => e.title).sort()).toEqual(['Cash before profit', 'Guide']);
    expect(await listEntries(h.db, outsider, { repositoryId: repo.id, at: 'main' })).toEqual(seen);
    expect(await listEntries(h.db, outsider, { repositoryId: repo.id, at: '1.0' })).toEqual(seen);
    for (const at of [v2.version.id, `draft:${openDraft.id}`])
      await expectHubError(listEntries(h.db, outsider, { repositoryId: repo.id, at }), 'NOT_FOUND');
    await expectHubError(
      compareRepositoryVersions(h.db, outsider, {
        repositoryId: repo.id,
        from: '1.0',
        to: v2.version.id,
      }),
      'NOT_FOUND',
    );
    await expectHubError(
      getEntry(h.db, outsider, { repositoryId: repo.id, entryId: v2.entryIds[0]! }),
      'NOT_FOUND',
    );
    expect(
      (await listVersions(h.db, outsider, { repositoryId: repo.id })).map((v) => v.id),
    ).toEqual([release.commitId]);
    expect(await listDrafts(h.db, outsider, { repositoryId: repo.id })).toEqual([]);
    const entry = await getEntry(h.db, outsider, {
      repositoryId: repo.id,
      entryId: v1.entryIds[0]!,
    });
    expect(entry.authorship?.createdBy.id).toBe(h.org.editor.id);
    expect(entry.provenance).toMatchObject({ basis: 'expert-knowledge' });
    expect(
      (await listContributors(h.db, outsider, { repositoryId: repo.id })).map((c) => c.actor.id),
    ).toEqual([h.org.editor.id]);

    // Files: the released attachment is readable outside, the unreleased one is not.
    expect(await h.visibleFiles(outsider, [releasedFile, laterFile])).toEqual([releasedFile]);
    expect((await h.visibleFiles(h.org.viewer, [releasedFile, laterFile])).sort()).toEqual(
      [releasedFile, laterFile].sort(),
    );
    const rows = await h.owner.query(
      `select published from objects where repository_id = $1 and published`,
      [repo.id],
    );
    expect(rows.rows.length).toBe(3); // the tree and its two entries

    // Company-private entries: only in private repositories, and then never shared or public.
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    const note = {
      typeId: 'hub.private-note',
      data: { name: 'Our margin', about: { entryId: v1.entryIds[0]! }, body: 'We run at 12%.' },
    };
    await expectHubError(
      putDraftEntry(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id, entry: note }),
      'VISIBILITY_NOT_ALLOWED',
    );
    const fork = await h.newRepository(h.org.owner, { name: 'Our copy' });
    const first = await h.write(h.org.editor, fork.id, [principle('Cash before profit')]);
    await h.write(h.org.editor, fork.id, [
      { ...note, data: { ...note.data, about: { entryId: first.entryIds[0]! } } },
    ]);
    expect(
      (await getRepository(h.db, h.org.owner, { repositoryId: fork.id })).containsPrivateClass,
    ).toBe(true);
    for (const visibility of ['public', 'shared'] as const)
      await expectHubError(
        setVisibility(h.db, h.org.owner, { repositoryId: fork.id, visibility }),
        'VISIBILITY_NOT_ALLOWED',
      );
    await expectHubError(
      addShare(h.db, h.org.owner, {
        repositoryId: fork.id,
        granteeKind: 'organisation',
        granteeId: h.outside.id,
      }),
      'VISIBILITY_NOT_ALLOWED',
    );
    await expectHubError(getRepository(h.db, outsider, { repositoryId: fork.id }), 'NOT_FOUND');
  });

  it('acceptance 8: an agent writes only to its own draft and cannot save to the main version or release', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Agent work' });
    await h.write(h.org.owner, repo.id, [principle('Start')]);
    const agent = await h.agentFor(h.org.editor);
    const before = await listEntries(h.db, h.org.owner, { repositoryId: repo.id });

    const own = await createDraft(h.db, agent, { repositoryId: repo.id, title: 'Agent draft' });
    expect(own.ownerUserId).toBe(h.org.editor.id);
    await putDraftEntry(h.db, agent, {
      repositoryId: repo.id,
      draftId: own.id,
      entry: principle('Agent idea'),
    });
    await saveVersion(h.db, agent, {
      repositoryId: repo.id,
      draftId: own.id,
      message: 'Agent version',
    });

    for (const person of [h.org.owner, h.org.approver]) {
      const other = await createDraft(h.db, person, { repositoryId: repo.id });
      await expectHubError(
        putDraftEntry(h.db, agent, {
          repositoryId: repo.id,
          draftId: other.id,
          entry: principle('Sneaky'),
        }),
        'FORBIDDEN',
      );
      await expectHubError(
        saveVersion(h.db, agent, { repositoryId: repo.id, draftId: other.id, message: 'x' }),
        'FORBIDDEN',
      );
    }

    await expectHubError(
      publishDraft(h.db, agent, { repositoryId: repo.id, draftId: own.id }),
      'AGENT_NOT_ALLOWED',
    );
    await expectHubError(
      createRelease(h.db, agent, { repositoryId: repo.id, version: '1.0' }),
      'AGENT_NOT_ALLOWED',
    );
    expect(await listEntries(h.db, h.org.owner, { repositoryId: repo.id })).toEqual(before);
    expect(await listReleases(h.db, h.org.owner, { repositoryId: repo.id })).toEqual([]);

    // A person saves the agent's draft to the main version.
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: own.id });
    const after = await listEntries(h.db, h.org.owner, { repositoryId: repo.id });
    expect(after.entries.map((e) => e.title).sort()).toEqual(['Agent idea', 'Start']);
  });
});
