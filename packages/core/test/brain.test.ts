/**
 * The Company Brain service. Real PostgreSQL, everything as hub_app through the services.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_KIND_RULES } from '@playbook/contracts';
import { schema, withActor } from '@playbook/db';
import {
  BRAIN_EXPECTED_TYPES,
  addShare,
  createDraft,
  createRelease,
  createRepository,
  ensureBrain,
  getBrain,
  getEntry,
  getRepository,
  listDrafts,
  listEntries,
  listMissingInformation,
  listRelationships,
  listReleases,
  listVersions,
  putBrainEntry,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  setVisibility,
  updateRepository,
  type MissingItem,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';
import {
  freshOrganisation,
  objective,
  profile,
  relationship,
  role,
  stated,
  system,
  writeBrain,
} from './brain-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const issuesOf = (error: { details?: { issues?: unknown[] } }) => error.details?.issues ?? [];

describe('Company Brain', () => {
  it('A brain repository cannot be made public, shared or forked', async () => {
    const org = await freshOrganisation(h);
    const brain = await ensureBrain(h.db, org.editor);
    expect(brain).toMatchObject({ kind: 'brain', visibility: 'private', orgId: org.id });
    expect((await ensureBrain(h.db, org.owner)).id).toBe(brain.id);

    // Only one, and never anything but private.
    await expectPlaybookError(
      createRepository(h.db, org.owner, { kind: 'brain', name: 'Second brain' }),
      'SINGLETON_EXISTS',
    );
    await expectPlaybookError(
      createRepository(h.db, org.owner, {
        kind: 'brain',
        name: 'Public brain',
        visibility: 'public',
      }),
      'VISIBILITY_NOT_ALLOWED',
    );

    // Not public, not shared.
    for (const visibility of ['public', 'shared'] as const)
      await expectPlaybookError(
        setVisibility(h.db, org.owner, { repositoryId: brain.id, visibility }),
        'VISIBILITY_NOT_ALLOWED',
      );
    await expectPlaybookError(
      addShare(h.db, org.owner, {
        repositoryId: brain.id,
        granteeKind: 'organisation',
        granteeId: h.outside.id,
      }),
      'VISIBILITY_NOT_ALLOWED',
    );
    // Even a direct write by the application role is refused by row-level security.
    await expect(
      withActor(h.db, org.owner, (tx) =>
        tx
          .update(schema.repositories)
          .set({ visibility: 'public' })
          .where(eq(schema.repositories.id, brain.id)),
      ),
    ).rejects.toThrow();

    // Not forked: forks are taken from a release, and a brain has none and can have none; it
    // takes no contributions; and no other organisation can even see it to fork it.
    expect(REPOSITORY_KIND_RULES.brain.forkable).toBe(false);
    await writeBrain(h, org.editor, [profile('Fork Test Ltd')]);
    await expectPlaybookError(
      createRelease(h.db, org.owner, { repositoryId: brain.id, version: '1.0', notes: 'No' }),
      'FORBIDDEN',
    );
    expect(await listReleases(h.db, org.owner, { repositoryId: brain.id })).toEqual([]);
    await expectPlaybookError(
      updateRepository(h.db, org.owner, { repositoryId: brain.id, acceptsContributions: true }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      getRepository(h.db, h.outside.owner, { repositoryId: brain.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      listEntries(h.db, h.outside.owner, { repositoryId: brain.id }),
      'NOT_FOUND',
    );

    const after = await getRepository(h.db, org.owner, { repositoryId: brain.id });
    expect(after).toMatchObject({
      visibility: 'private',
      latestRelease: null,
      acceptsContributions: false,
      forkOf: null,
    });
  });

  it('A fact with no basis or source is rejected', async () => {
    const org = await freshOrganisation(h);
    const brain = await ensureBrain(h.db, org.editor);
    const fact = { typeId: 'hub.company.fact', data: { name: 'Margin', statement: 'It is 12%.' } };

    const none = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, { entry: fact }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(none)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: '/provenance/basis', code: 'required' }),
        expect.objectContaining({ field: '/provenance/sources', code: 'required' }),
      ]),
    );
    const noSource = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: fact,
        provenance: { basis: 'verified-fact', sources: [] },
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(noSource)).toEqual([
      expect.objectContaining({ field: '/provenance/sources', code: 'required' }),
    ]);
    const noBasis = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: fact,
        provenance: { sources: [stated(org.editor)] },
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(noBasis)).toEqual([
      expect.objectContaining({ field: '/provenance/basis', code: 'required' }),
    ]);
    const fromTheAuthor = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: fact,
        provenance: { basis: 'expert-knowledge', sources: [stated(org.editor)] },
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(fromTheAuthor)).toEqual([
      expect.objectContaining({ field: '/provenance/basis', code: 'not-an-option' }),
    ]);

    // Through the repository service directly, an empty source list is refused too.
    const draft = await createDraft(h.db, org.editor, { repositoryId: brain.id });
    await expectPlaybookError(
      putDraftEntry(h.db, org.editor, {
        repositoryId: brain.id,
        draftId: draft.id,
        entry: fact,
        provenance: { basis: 'assumption', sources: [] },
      }),
      'VALIDATION_FAILED',
    );

    // Nothing was stored: no fact in the main version or the draft, and no other draft left.
    expect((await listEntries(h.db, org.editor, { repositoryId: brain.id })).entries).toEqual([]);
    const drafts = await listDrafts(h.db, org.editor, { repositoryId: brain.id });
    expect(drafts.map((d) => d.id)).toEqual([draft.id]);
    expect(drafts[0]!.pendingChanges).toEqual([]);

    // With a basis and a source it is saved, and both are recorded with it.
    const source = stated(org.editor);
    const written = await writeBrain(h, org.editor, [
      { ...fact, provenance: { basis: 'verified-fact', sources: [source] } },
    ]);
    const read = await getEntry(h.db, org.viewer, {
      repositoryId: brain.id,
      entryId: written.entryIds[0]!,
    });
    expect(read.provenance).toMatchObject({ basis: 'verified-fact', sources: [source] });
  });

  it("One organisation cannot read another's brain", async () => {
    const org = await freshOrganisation(h);
    const secret = 'Confidential margin target 31%';
    const written = await writeBrain(h, org.editor, [
      { typeId: 'hub.company.fact', data: { name: secret, statement: secret } },
      role('Finance director'),
    ]);
    const brainId = written.repositoryId;
    const outsiderAgent = await h.agentFor(h.outside.owner, 'owner');

    for (const outsider of [h.outside.owner, h.outside.viewer, outsiderAgent]) {
      const refusals = [
        () => getBrain(h.db, outsider, { orgId: org.id }),
        () => listMissingInformation(h.db, outsider, { orgId: org.id }),
        () => listRelationships(h.db, outsider, { orgId: org.id }),
        () => getRepository(h.db, outsider, { repositoryId: brainId }),
        () => listEntries(h.db, outsider, { repositoryId: brainId }),
        () => getEntry(h.db, outsider, { repositoryId: brainId, entryId: written.entryIds[0]! }),
        () => listVersions(h.db, outsider, { repositoryId: brainId }),
        () => putBrainEntry(h.db, outsider, { draftId: written.draftId, entry: role('Spy') }),
      ];
      for (const refusal of refusals) {
        const error = await expectPlaybookError(refusal(), 'NOT_FOUND');
        expect(JSON.stringify(error)).not.toContain(secret);
      }
    }

    // Underneath, row-level security shows the outsider none of the brain's rows.
    const seen = await withActor(h.db, h.outside.owner, async (tx) => ({
      repositories: await tx
        .select()
        .from(schema.repositories)
        .where(eq(schema.repositories.id, brainId)),
      objects: await tx
        .select()
        .from(schema.objects)
        .where(eq(schema.objects.repositoryId, brainId)),
      commits: await tx
        .select()
        .from(schema.commits)
        .where(eq(schema.commits.repositoryId, brainId)),
    }));
    expect(seen).toEqual({ repositories: [], objects: [], commits: [] });

    // The outsider's own brain is a different one.
    const theirs = await getBrain(h.db, h.outside.owner);
    expect(theirs.repository.id).not.toBe(brainId);
    expect(theirs.repository.orgId).toBe(h.outside.id);
    expect(theirs.entryCounts).toEqual({});
  });

  it('A relationship to a missing entry is rejected', async () => {
    const org = await freshOrganisation(h);
    const written = await writeBrain(h, org.editor, [role('Finance director'), system('Ledger')]);
    const [roleId, systemId] = written.entryIds as [string, string];
    const elsewhere = await writeBrain(h, h.outside.editor, [system('Their ledger')]);

    for (const missing of [randomUUID(), elsewhere.entryIds[0]!]) {
      const error = await expectPlaybookError(
        putBrainEntry(h.db, org.editor, {
          entry: relationship('Finance uses it', roleId, missing),
          provenance: { basis: 'assumption', sources: [stated(org.editor)] },
        }),
        'VALIDATION_FAILED',
      );
      expect(issuesOf(error)).toEqual([
        expect.objectContaining({ field: '/entry/data/to', code: 'invalid-reference' }),
      ]);
    }
    expect((await listRelationships(h.db, org.editor)).items).toEqual([]);

    // To an entry that exists, it is saved and listed.
    const linked = await writeBrain(h, org.editor, [
      relationship('Finance uses the ledger', roleId, systemId),
    ]);
    expect((await listRelationships(h.db, org.viewer)).items).toEqual([
      {
        id: linked.entryIds[0],
        from: roleId,
        to: systemId,
        kind: 'uses',
        name: 'Finance uses the ledger',
        fromTitle: 'Finance director',
        toTitle: 'Ledger',
      },
    ]);

    // Removing the entry it points at would leave it pointing at nothing, so saving is refused.
    const draft = await createDraft(h.db, org.editor, { repositoryId: linked.repositoryId });
    await removeDraftEntry(h.db, org.editor, {
      repositoryId: linked.repositoryId,
      draftId: draft.id,
      entryId: systemId,
    });
    const error = await expectPlaybookError(
      saveVersion(h.db, org.editor, {
        repositoryId: linked.repositoryId,
        draftId: draft.id,
        message: 'Removed the ledger',
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(error)).toContainEqual(
      expect.objectContaining({
        field: `/entries/${linked.entryIds[0]}/data/to`,
        code: 'invalid-reference',
      }),
    );
  });

  it('The missing-information list updates when a fact is supplied', async () => {
    const org = await freshOrganisation(h);
    const keys = async () =>
      (await listMissingInformation(h.db, org.viewer, { limit: 200 })).items.map((i) => i.key);

    // A new brain is missing one of everything the product expects, in order.
    await ensureBrain(h.db, org.editor);
    expect(await keys()).toEqual(BRAIN_EXPECTED_TYPES.map((t) => `type:${t}`));

    // An objective typed in as an assumption: objectives are no longer missing, but it is to
    // confirm.
    const written = await writeBrain(h, org.editor, [objective('Release £2m of cash')]);
    const objectiveId = written.entryIds[0]!;
    const page = await listMissingInformation(h.db, org.viewer, { limit: 200 });
    expect(page.items.map((i) => i.key)).not.toContain('type:hub.company.objective');
    expect(page.items).toContainEqual<MissingItem>({
      key: `confirm:${objectiveId}`,
      label: 'Release £2m of cash',
      reason: 'This is an assumption. Confirm it, or link it to company data.',
      kind: 'assumption',
      typeId: 'hub.company.objective',
      entryId: objectiveId,
    });

    // Confirmed, with its deadline: it leaves the list. (A version records provenance only for
    // entries it changes, so confirming goes with an edit; see brain-confirm.test.ts.)
    await writeBrain(h, org.editor, [
      {
        entryId: objectiveId,
        typeId: 'hub.company.objective',
        data: { name: 'Release £2m of cash', deadline: '2027-03-31' },
        provenance: { basis: 'verified-fact', sources: [stated(org.owner)] },
      },
    ]);
    expect(await keys()).not.toContain(`confirm:${objectiveId}`);

    // The profile supplied: it is no longer missing.
    await writeBrain(h, org.editor, [
      {
        ...profile('Northfield Foods'),
        provenance: { basis: 'verified-fact', sources: [stated(org.owner)] },
      },
    ]);
    const now = await keys();
    expect(now).not.toContain('type:hub.company.profile');
    expect(now).toEqual(
      BRAIN_EXPECTED_TYPES.filter(
        (t) => t !== 'hub.company.profile' && t !== 'hub.company.objective',
      ).map((t) => `type:${t}`),
    );
    expect((await getBrain(h.db, org.viewer)).profileComplete).toBe(true);
  });
});
