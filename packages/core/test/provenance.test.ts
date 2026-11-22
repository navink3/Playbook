/** Provenance: checks, the provenance table, and resolving sources for a reader (acceptance test 7). */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  INACCESSIBLE_SOURCE_LABEL,
  type Actor,
  type Commit,
  type EntryProvenance,
  type SourceRef,
} from '@hub/contracts';
import { withActor } from '@hub/db';
import {
  MAX_EXCERPT_LENGTH,
  checkProvenance,
  excerptAt,
  provenanceIssues,
  readProvenance,
  recordCommitProvenance,
  resolveSources,
} from '../src/index.js';
import { createHarness, expectHubError, type Harness } from './fixtures.js';

const hash = () => randomBytes(32).toString('hex');

let h: Harness;
let orgA: string;
let orgB: string;
let editorA: Actor;
let readerB: Actor;
let publicRepository: string;
let fileId: string;
let datasetId: string;
let connectionId: string;
let sessionId: string;
let answerId: string;
let runId: string;
let automationId: string;
let releasedCommit: string;
let draftCommit: string;
let releasedEntry: string;
const fileText = `${'Introduction. '.repeat(20)}Gross margin fell to 12% in March.${' More.'.repeat(600)}`;
const quoteStart = fileText.indexOf('Gross margin');
const quoteEnd = quoteStart + 'Gross margin fell to 12% in March.'.length;

async function insertCommit(
  repositoryId: string,
  orgId: string,
  author: Actor,
  provenance: EntryProvenance[],
  entries: Record<string, string>,
  published: boolean,
): Promise<Commit> {
  const treeHash = hash();
  await h.owner.query(
    `insert into objects (repository_id, org_id, hash, kind, body, published)
     values ($1, $2, $3, 'tree', $4, $5)`,
    [repositoryId, orgId, treeHash, JSON.stringify({ entries }), published],
  );
  const commit: Commit = {
    id: hash(),
    tree: treeHash,
    parents: [],
    author,
    message: 'A version',
    createdAt: new Date().toISOString(),
    kind: 'edit',
    provenance,
  };
  const { id, ...body } = commit;
  await h.owner.query(
    `insert into commits (repository_id, org_id, id, tree_hash, parents, author_kind, author_id,
       on_behalf_of, message, kind, body, published, committed_at)
     values ($1, $2, $3, $4, '{}', $5, $6, $7, $8, 'edit', $9, $10, $11)`,
    [
      repositoryId,
      orgId,
      id,
      treeHash,
      author.kind,
      author.id,
      author.onBehalfOf ?? null,
      body.message,
      JSON.stringify(body),
      published,
      body.createdAt,
    ],
  );
  return commit;
}

async function insertEntry(repositoryId: string, orgId: string, title: string, published: boolean) {
  const entryId = randomUUID();
  const entryHash = hash();
  await h.owner.query(
    `insert into objects (repository_id, org_id, hash, kind, body, published)
     values ($1, $2, $3, 'entry', $4, $5)`,
    [
      repositoryId,
      orgId,
      entryHash,
      JSON.stringify({
        id: entryId,
        typeId: 'playbook.principle',
        typeVersion: 1,
        data: { title },
      }),
      published,
    ],
  );
  return { entryId, entryHash };
}

beforeAll(async () => {
  h = await createHarness();
  orgA = await h.createOrganisation({ name: 'Alpha' });
  orgB = await h.createOrganisation({ name: 'Bravo' });
  editorA = await h.createMember(orgA, 'editor');
  readerB = await h.createMember(orgB, 'owner');
  publicRepository = await h.createRepository(orgA, editorA.id, { visibility: 'public' });

  // A released version with one entry, and an unreleased one.
  const released = await insertEntry(publicRepository, orgA, 'Price for value', true);
  releasedEntry = released.entryId;
  releasedCommit = (
    await insertCommit(
      publicRepository,
      orgA,
      editorA,
      [],
      { [released.entryId]: released.entryHash },
      true,
    )
  ).id;
  await h.owner.query(
    `insert into releases (repository_id, org_id, version, major, minor, commit_id, created_by)
     values ($1, $2, '1.0', 1, 0, $3, $4)`,
    [publicRepository, orgA, releasedCommit, editorA.id],
  );
  const unreleased = await insertEntry(publicRepository, orgA, 'Discount rules', false);
  draftCommit = (
    await insertCommit(
      publicRepository,
      orgA,
      editorA,
      [],
      { [unreleased.entryId]: unreleased.entryHash },
      false,
    )
  ).id;

  // Company material. The file is even published with the release, so B's row-level security
  // lets it read the file row: resolveSources must still show B only the label.
  fileId = randomUUID();
  await h.owner.query(
    `insert into files (id, org_id, repository_id, published_in_repository_id, name, media_type,
       size_bytes, sha256, storage_key, uploaded_by)
     values ($1, $2, $3, $3, 'March margin review.pdf', 'application/pdf', 100, $4, $5, $6)`,
    [fileId, orgA, publicRepository, hash(), `files/${fileId}`, editorA.id],
  );
  await h.owner.query(`insert into file_texts (file_id, org_id, text) values ($1, $2, $3)`, [
    fileId,
    orgA,
    fileText,
  ]);
  datasetId = randomUUID();
  await h.owner.query(
    `insert into datasets (id, org_id, name, created_by) values ($1, $2, 'Monthly sales', $3)`,
    [datasetId, orgA, editorA.id],
  );
  connectionId = randomUUID();
  await h.owner.query(
    `insert into connections (id, org_id, connector_id, connector_version, name, created_by)
     values ($1, $2, 'test-app', 1, 'Finance system', $3)`,
    [connectionId, orgA, editorA.id],
  );
  sessionId = randomUUID();
  answerId = randomUUID();
  await h.owner.query(
    `insert into capture_sessions (id, org_id, repository_id, created_by) values ($1, $2, $3, $4)`,
    [sessionId, orgA, publicRepository, editorA.id],
  );
  await h.owner.query(
    `insert into capture_answers (id, session_id, org_id, question_key, question, answer, answered_by)
     values ($1, $2, $3, 'discounts', 'Who approves discounts?', 'The sales director, above 10%.', $4)`,
    [answerId, sessionId, orgA, editorA.id],
  );
  automationId = randomUUID();
  await h.owner.query(
    `insert into automations (id, org_id, repository_id, entry_id, name, created_by_kind, created_by_id)
     values ($1, $2, $3, $4, 'Weekly margin report', 'user', $5)`,
    [automationId, orgA, publicRepository, randomUUID(), editorA.id],
  );
  runId = randomUUID();
  await h.owner.query(
    `insert into automation_runs (id, org_id, automation_id, mode, spec_commit_id, spec_hash, spec,
       trigger, started_by_kind, started_by_id)
     values ($1, $2, $3, 'test', $4, 'spec', '{}', '{}', 'user', $5)`,
    [runId, orgA, automationId, releasedCommit, editorA.id],
  );
});

afterAll(async () => {
  await h.close();
});

describe('resolveSources', () => {
  const now = new Date().toISOString();
  const companySources = (): SourceRef[] => [
    { kind: 'file', fileId, location: { start: quoteStart, end: quoteEnd } },
    { kind: 'dataset', datasetId, version: 1, column: 'revenue' },
    { kind: 'connector', connectionId, toolId: 'list-invoices', retrievedAt: now },
    { kind: 'person', userId: editorA.id, statedAt: now },
    { kind: 'capture-answer', sessionId, answerId },
    { kind: 'run', runId },
  ];

  it('7. resolveSources shows INACCESSIBLE_SOURCE_LABEL, with no excerpt or link, to a reader outside the source’s organisation, and the excerpt to a member', async () => {
    const sources = companySources();
    for (const options of [{}, { ownerOrgId: orgA }]) {
      const outside = await withActor(h.db, readerB, (tx) =>
        resolveSources(tx, readerB, sources, options),
      );
      expect(outside).toHaveLength(sources.length);
      for (const [i, resolved] of outside.entries()) {
        expect(resolved, sources[i]!.kind).toEqual({
          source: sources[i],
          label: INACCESSIBLE_SOURCE_LABEL,
          accessible: false,
        });
      }
      expect(JSON.stringify(outside)).not.toMatch(/margin|Monthly sales|Finance system|discount/i);
    }

    const inside = await withActor(h.db, editorA, (tx) => resolveSources(tx, editorA, sources));
    expect(inside.every((r) => r.accessible)).toBe(true);
    const [file, dataset, connector, person, answer, run] = inside;
    expect(file).toMatchObject({
      label: 'March margin review.pdf',
      excerpt: 'Gross margin fell to 12% in March.',
      href: `/api/v1/files/${fileId}/content`,
    });
    expect(dataset).toMatchObject({
      label: 'Monthly sales, version 1, column revenue',
      href: `/data/${datasetId}`,
    });
    expect(connector).toMatchObject({
      label: 'Finance system',
      href: `/connections/${connectionId}`,
    });
    expect(person).toMatchObject({ label: 'Stated by Person (editor)' });
    expect(answer).toMatchObject({
      label: 'Answer to "Who approves discounts?"',
      excerpt: 'The sales director, above 10%.',
      href: `/repositories/${publicRepository}/capture/${sessionId}`,
    });
    expect(run).toMatchObject({
      label: 'Run of Weekly margin report',
      href: `/automations/${automationId}/runs/${runId}`,
    });

    // A member reading content owned by another organisation sees labels too.
    const elsewhere = await withActor(h.db, editorA, (tx) =>
      resolveSources(tx, editorA, sources, { ownerOrgId: orgB }),
    );
    expect(
      elsewhere.every((r) => r.label === INACCESSIBLE_SOURCE_LABEL && !r.excerpt && !r.href),
    ).toBe(true);
  });

  it('entry sources resolve where the reader can read that version; outside sources always', async () => {
    const sources: SourceRef[] = [
      {
        kind: 'entry',
        repositoryId: publicRepository,
        entryId: releasedEntry,
        commitId: releasedCommit,
      },
      {
        kind: 'entry',
        repositoryId: publicRepository,
        entryId: releasedEntry,
        commitId: draftCommit,
      },
      { kind: 'entry', repositoryId: randomUUID(), entryId: randomUUID(), commitId: hash() },
      { kind: 'external', title: 'Pricing survey 2026', url: 'https://example.com/survey' },
      { kind: 'external', title: 'Not a web link', url: 'javascript:alert(1)' },
    ];
    const outside = await withActor(h.db, readerB, (tx) => resolveSources(tx, readerB, sources));
    expect(outside.map((r) => r.accessible)).toEqual([true, false, false, true, true]);
    expect(outside[0]).toMatchObject({
      label: 'Price for value (Pricing playbook)',
      href: `/repositories/${publicRepository}/entries/${releasedEntry}?version=${releasedCommit}`,
    });
    expect(outside[1]!.label).toBe(INACCESSIBLE_SOURCE_LABEL);
    expect(outside[3]).toMatchObject({
      label: 'Pricing survey 2026',
      href: 'https://example.com/survey',
    });
    expect(outside[4]!.href).toBeUndefined();
  });

  it('excerpts are at most 2,000 characters, by position or page', () => {
    expect(excerptAt(fileText, { start: quoteStart, end: quoteEnd })).toBe(
      'Gross margin fell to 12% in March.',
    );
    expect(excerptAt(fileText)).toHaveLength(MAX_EXCERPT_LENGTH);
    expect(excerptAt(fileText, { start: 10 })).toHaveLength(MAX_EXCERPT_LENGTH);
    expect(
      excerptAt('abcdef', { page: 2 }, [
        { page: 1, start: 0, end: 3 },
        { page: 2, start: 3, end: 6 },
      ]),
    ).toBe('def');
    expect(excerptAt('abc', { start: 10, end: 20 })).toBe('');
  });
});

describe('provenance table', () => {
  it('mirrors a commit’s provenance once, and outsiders read it only once released', async () => {
    const entryId = randomUUID();
    const provenance: EntryProvenance[] = [
      { entryId, basis: 'expert-knowledge', sources: [], ai: 'none' },
      {
        entryId: randomUUID(),
        basis: 'industry-knowledge',
        sources: [{ kind: 'external', title: 'Survey' }],
        ai: 'ai-proposed',
        acceptedBy: editorA.id,
      },
    ];
    const commit = await insertCommit(publicRepository, orgA, editorA, provenance, {}, false);
    const scope = { repositoryId: publicRepository, orgId: orgA, kind: 'knowledge' as const };
    expect(await withActor(h.db, editorA, (tx) => recordCommitProvenance(tx, scope, commit))).toBe(
      2,
    );
    expect(await withActor(h.db, editorA, (tx) => recordCommitProvenance(tx, scope, commit))).toBe(
      2,
    );

    const inside = await withActor(h.db, editorA, (tx) =>
      readProvenance(tx, publicRepository, entryId),
    );
    expect(inside).toEqual([
      {
        repositoryId: publicRepository,
        commitId: commit.id,
        entryId,
        provenance: provenance[0],
        actor: editorA,
        published: false,
        recordedAt: expect.any(String),
      },
    ]);
    expect(
      await withActor(h.db, readerB, (tx) => readProvenance(tx, publicRepository, entryId)),
    ).toEqual([]);

    // The release service marks the version published; then outsiders read it.
    await h.owner.query(`update commits set published = true where id = $1`, [commit.id]);
    await h.owner.query(`update provenance set published = true where commit_id = $1`, [commit.id]);
    expect(
      await withActor(h.db, readerB, (tx) => readProvenance(tx, publicRepository, entryId)),
    ).toHaveLength(1);

    await expectHubError(
      withActor(h.db, editorA, (tx) =>
        recordCommitProvenance(tx, scope, { ...commit, id: hash() }),
      ),
      'NOT_FOUND',
    );
    // An outsider cannot index provenance into another organisation's repository.
    await expect(
      withActor(h.db, readerB, (tx) =>
        recordCommitProvenance(tx, scope, { ...commit, id: releasedCommit }),
      ),
    ).rejects.toThrow();
  });
});

describe('checkProvenance', () => {
  const id = randomUUID();
  const fields = (kind: 'knowledge' | 'brain' | 'industry', records: unknown, changed?: string[]) =>
    provenanceIssues(kind, records, changed ? { changedEntryIds: changed } : {}).map(
      (i) => `${i.field} ${i.code}`,
    );

  it('enforces the rules by repository kind', () => {
    const authored = { entryId: id, basis: 'expert-knowledge', sources: [], ai: 'none' };
    expect(fields('knowledge', [authored], [id])).toEqual([]);
    expect(fields('brain', [authored])).toEqual([
      '/provenance/0/basis not-an-option',
      '/provenance/0/sources too-short',
    ]);
    expect(fields('industry', [{ ...authored, basis: 'verified-fact' }])).toEqual([
      '/provenance/0/basis not-an-option',
    ]);
    expect(fields('knowledge', [{ ...authored, ai: 'ai-proposed-edited' }])).toEqual([
      '/provenance/0/sources too-short',
      '/provenance/0/acceptedBy required',
    ]);
    expect(() => checkProvenance('knowledge', [authored])).not.toThrow();
    expect(() => checkProvenance('brain', [authored])).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
  });

  it('change request 013: an industry pack entry takes the industry-knowledge basis only', () => {
    const record = (basis: string) => [{ entryId: id, basis, sources: [], ai: 'none' }];
    expect(fields('industry', record('industry-knowledge'))).toEqual([]);
    for (const basis of ['verified-fact', 'assumption', 'expert-knowledge'])
      expect(fields('industry', record(basis)), basis).toEqual([
        '/provenance/0/basis not-an-option',
      ]);
    expect(provenanceIssues('industry', record('assumption'))[0]?.message).toBe(
      'Everything in an industry pack is industry knowledge.',
    );
    // An unknown basis is one issue, as in any repository; other kinds are unchanged.
    expect(fields('industry', record('rumour'))).toEqual(['/provenance/0/basis not-an-option']);
    expect(fields('knowledge', record('assumption'))).toEqual([]);
    expect(() => checkProvenance('industry', record('expert-knowledge'))).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
  });

  it('needs exactly one record per changed entry, and sources that are pointers only', () => {
    const other = randomUUID();
    const authored = { entryId: id, basis: 'expert-knowledge', sources: [], ai: 'none' };
    expect(fields('knowledge', [authored], [id, other])).toEqual(['/provenance required']);
    expect(fields('knowledge', [authored, authored], [id])).toEqual([
      '/provenance/1/entryId not-unique',
    ]);
    expect(fields('knowledge', [{ ...authored, entryId: other }], [id])).toEqual([
      '/provenance/0/entryId invalid-reference',
      '/provenance required',
    ]);
    expect(
      fields('knowledge', [
        {
          ...authored,
          note: 'x',
          sources: [
            { kind: 'file', fileId: 'f', text: 'quoted' },
            { kind: 'dataset', datasetId: 'd', version: 0 },
            { kind: 'connector', connectionId: 'c', toolId: 't', retrievedAt: 'yesterday' },
            { kind: 'file', fileId: 'f', location: { start: 5, end: 2 } },
            { kind: 'rumour' },
            { kind: 'external' },
          ],
        },
      ]),
    ).toEqual([
      '/provenance/0/note unknown-field',
      '/provenance/0/sources/0/text unknown-field',
      '/provenance/0/sources/1/version wrong-type',
      '/provenance/0/sources/2/retrievedAt invalid-format',
      '/provenance/0/sources/3/location/end out-of-range',
      '/provenance/0/sources/4/kind not-an-option',
      '/provenance/0/sources/5/title required',
    ]);
    expect(fields('knowledge', 'not a list')).toEqual(['/provenance required']);
  });
});
