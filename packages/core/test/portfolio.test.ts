/**
 * Portfolio against real PostgreSQL, as hub_app. A fund runs a portfolio of five companies and
 * shares a playbook with it; the companies fork its releases, keep them up to date or not, and
 * choose metric values from their Company Brain to share.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { schema, withActor } from '@playbook/db';
import type { Actor } from '@playbook/contracts';
import {
  OUTSIDE_FIELDS,
  applyUpdate,
  getEntry,
  getPortfolioAdoption,
  getRepository,
  listEntries,
  listPortfolioLibrary,
  listSharedMetrics,
  listUpdateRecommendations,
  previewUpdate,
  recommendUpdate,
  revokeSharedMetric,
  shareMetric,
  type PortfolioAdoption,
} from '../src/index.js';
import { insertDataset, metric, writeBrain } from './brain-fixtures.js';
import { expectPlaybookError } from './fixtures.js';
import { edit, principle, publishSource, release } from './forks-fixtures.js';
import { emailCount } from './notifications-fixtures.js';
import { createPortfolioHarness, type PortfolioHarness } from './portfolio-fixtures.js';

let h: PortfolioHarness;

beforeAll(async () => {
  h = await createPortfolioHarness();
}, 120_000);
afterAll(async () => {
  await h.close();
});

/** Rows of a table the actor can read under row-level security, for one column value. */
async function visibleRows(actor: Actor, table: string, column: string, value: string) {
  return withActor(h.db, actor, async (tx) => {
    const result = await tx.execute(
      sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${value}`,
    );
    return Number((result.rows[0] as { n: number }).n);
  });
}

/** The adoption of one repository, member by member, as plain values. */
function adoptionTable(view: PortfolioAdoption, repositoryId: string) {
  const repository = view.repositories.find((r) => r.repository.id === repositoryId);
  if (!repository) return null;
  return {
    latest: repository.latestRelease.version,
    members: Object.fromEntries(
      repository.members.map((m) => [
        m.orgId,
        m.forked
          ? {
              forked: m.forkedRelease,
              current: m.currentRelease,
              behind: m.releasesBehind,
              forks: m.forks,
            }
          : 'not forked',
      ]),
    ),
  };
}

describe('portfolio', () => {
  it('The adoption view is correct across three releases and five members', async () => {
    const [m1, m2, m3, m4, m5] = h.members as [
      (typeof h.members)[0],
      (typeof h.members)[0],
      (typeof h.members)[0],
      (typeof h.members)[0],
      (typeof h.members)[0],
    ];
    const source = await publishSource(h, { visibility: 'shared', name: 'Adoption playbook' });
    await h.share(source.repository.id);
    // Not in the adoption view: a library repository with no release, and a private one shared
    // with the portfolio (a share takes effect only while the repository is shared).
    const unreleased = await h.newRepository(h.org.owner, {
      name: 'Unreleased playbook',
      visibility: 'shared',
    });
    await h.share(unreleased.id);
    const closed = await h.newRepository(h.org.owner, { name: 'Closed playbook' });
    await edit(h, h.org.editor, closed.id, { put: [principle('Closed', 'Kept in.')] });
    await h.share(closed.id);
    const view = () => getPortfolioAdoption(h.db, h.org.owner, { groupId: h.group.id });

    // Release 1.0: the first member forks it.
    await h.forkInto(m1.editor, source.repository.id, source.r10.id);
    let table = adoptionTable(await view(), source.repository.id);
    expect(table).toEqual({
      latest: '1.0',
      members: {
        [m1.id]: { forked: '1.0', current: '1.0', behind: 0, forks: 1 },
        [m2.id]: 'not forked',
        [m3.id]: 'not forked',
        [m4.id]: 'not forked',
        [m5.id]: 'not forked',
      },
    });
    // The invited organisation and the bystander are not members; the fund is not one either.
    const members = (await view()).repositories[0]!.members.map((m) => m.orgId);
    expect(members).toHaveLength(5);
    expect(members).not.toContain(h.invited.id);
    expect(members).not.toContain(h.bystander.id);
    expect(members).not.toContain(h.org.id);

    // Release 1.1: the first member falls one behind; the second forks 1.1.
    await edit(h, h.org.editor, source.repository.id, {
      put: [{ entryId: source.ids.p, ...principle('Cash first', 'Fix the cash cycle, now.') }],
    });
    const r11 = await release(h, source, '1.1');
    await h.forkInto(m2.editor, source.repository.id, r11.id);
    table = adoptionTable(await view(), source.repository.id);
    expect(table).toEqual({
      latest: '1.1',
      members: {
        [m1.id]: { forked: '1.0', current: '1.0', behind: 1, forks: 1 },
        [m2.id]: { forked: '1.1', current: '1.1', behind: 0, forks: 1 },
        [m3.id]: 'not forked',
        [m4.id]: 'not forked',
        [m5.id]: 'not forked',
      },
    });

    // Release 1.2: the third forks 1.0 and takes the update to 1.2; the fifth forks 1.2 and
    // also has an older fork of 1.0, so its most up-to-date fork is shown. The fourth never forks.
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Speed', 'Collect sooner.')],
    });
    const r12 = await release(h, source, '1.2');
    const m3Fork = await h.forkInto(m3.editor, source.repository.id, source.r10.id);
    const preview = await previewUpdate(h.db, m3.editor, { repositoryId: m3Fork });
    await applyUpdate(h.db, m3.editor, {
      repositoryId: m3Fork,
      updateId: preview.updateId,
      expectedVersionId: preview.forkVersionId,
      decisions: preview.incoming.map((c) => ({ entryId: c.entryId, decision: 'accept' })),
      resolutions: [],
    });
    await h.forkInto(m5.editor, source.repository.id, source.r10.id);
    await h.forkInto(m5.editor, source.repository.id, r12.id);

    const final = await view();
    expect(adoptionTable(final, source.repository.id)).toEqual({
      latest: '1.2',
      members: {
        [m1.id]: { forked: '1.0', current: '1.0', behind: 2, forks: 1 },
        [m2.id]: { forked: '1.1', current: '1.1', behind: 1, forks: 1 },
        [m3.id]: { forked: '1.0', current: '1.2', behind: 0, forks: 1 },
        [m4.id]: 'not forked',
        [m5.id]: { forked: '1.2', current: '1.2', behind: 0, forks: 2 },
      },
    });
    expect(final.repositories.map((r) => r.repository.id)).toEqual([source.repository.id]);
    // The library holds both shared repositories; the private one is not in it.
    const library = await listPortfolioLibrary(h.db, h.org.viewer, { groupId: h.group.id });
    expect(library.map((x) => [x.repository.name, x.latestRelease?.version ?? null])).toEqual([
      ['Adoption playbook', '1.2'],
      ['Unreleased playbook', null],
    ]);

    // Only the owner organisation's owners, admins and approvers see adoption; members never.
    await expectPlaybookError(
      getPortfolioAdoption(h.db, h.org.editor, { groupId: h.group.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getPortfolioAdoption(h.db, m1.owner, { groupId: h.group.id }),
      'NOT_FOUND',
    );
    expect(await getPortfolioAdoption(h.db, h.org.approver, { groupId: h.group.id })).toEqual(
      final,
    );
  });

  it('The owner cannot read any fork’s content or any metric not shared', async () => {
    const member = h.members[0]!;
    const source = await publishSource(h, { visibility: 'shared', name: 'Isolation playbook' });
    await h.share(source.repository.id);
    const forkId = await h.forkInto(member.editor, source.repository.id, source.r10.id);
    // The member's own customisation of its fork.
    const [x] = (await edit(
      h,
      member.editor,
      forkId,
      {
        put: [
          { entryId: source.ids.p, ...principle('Cash first', 'Fix the cash cycle, our way.') },
          principle('Our own rule', 'Never discount in the last week of a quarter.'),
        ],
      },
      'Fitted to our company',
    )) as [string, string];

    // The member's Company Brain: two metric values, one shared; and a dataset.
    const brain = await writeBrain(h, member.owner, [
      metric('Gross margin'),
      metric('Headcount cost'),
    ]);
    const [sharedEntry, privateEntry] = brain.entryIds as [string, string];
    const datasetId = await insertDataset(h, member.id, member.owner.id, ['revenue']);
    const shared = await shareMetric(h.db, member.owner, {
      groupId: h.group.id,
      brainEntryId: sharedEntry,
      label: 'Gross margin',
    });

    for (const owner of [h.org.owner, h.org.admin, h.org.approver]) {
      // The fork and its content: not found through any service.
      await expectPlaybookError(getRepository(h.db, owner, { repositoryId: forkId }), 'NOT_FOUND');
      await expectPlaybookError(listEntries(h.db, owner, { repositoryId: forkId }), 'NOT_FOUND');
      await expectPlaybookError(
        getEntry(h.db, owner, { repositoryId: forkId, entryId: x }),
        'NOT_FOUND',
      );
      // Nor directly under row-level security.
      for (const table of ['objects', 'commits', 'refs', 'provenance', 'fork_updates'])
        expect(
          await visibleRows(
            owner,
            table,
            table === 'fork_updates' ? 'fork_repository_id' : 'repository_id',
            forkId,
          ),
        ).toBe(0);
      expect(await visibleRows(owner, 'repositories', 'id', forkId)).toBe(0);
      // The Company Brain, its data and runs.
      await expectPlaybookError(
        getRepository(h.db, owner, { repositoryId: brain.repositoryId }),
        'NOT_FOUND',
      );
      expect(await visibleRows(owner, 'objects', 'repository_id', brain.repositoryId)).toBe(0);
      expect(await visibleRows(owner, 'datasets', 'id', datasetId)).toBe(0);
      expect(await visibleRows(owner, 'automation_runs', 'org_id', member.id)).toBe(0);

      // Metrics: the shared one only, as copied.
      const metrics = await listSharedMetrics(h.db, owner, { groupId: h.group.id });
      const fromMember = metrics.filter((m) => m.orgId === member.id);
      expect(fromMember).toEqual([
        {
          id: shared.id,
          groupId: h.group.id,
          orgId: member.id,
          orgName: expect.any(String),
          label: 'Gross margin',
          values: [{ asOf: '2026-10-31', value: { value: 12, unit: 'percent' } }],
          sharedBy: member.owner.id,
          sharedAt: expect.any(String),
        },
      ]);
      expect(JSON.stringify(metrics)).not.toContain(privateEntry);
      expect(JSON.stringify(metrics)).not.toContain(sharedEntry);
      const rows = await withActor(h.db, owner, (tx) =>
        tx
          .select({ id: schema.sharedMetrics.id })
          .from(schema.sharedMetrics)
          .where(eq(schema.sharedMetrics.orgId, member.id)),
      );
      expect(rows.map((r) => r.id)).toEqual([shared.id]);

      // The adoption view names the release, never the fork or what it holds.
      const adoption = JSON.stringify(
        await getPortfolioAdoption(h.db, owner, { groupId: h.group.id }),
      );
      expect(adoption).not.toContain(forkId);
      expect(adoption).not.toContain('our way');
      expect(adoption).not.toContain('Never discount');
    }

    // The owner cannot share or stop sharing for a member.
    await expectPlaybookError(
      shareMetric(h.db, h.org.owner, {
        groupId: h.group.id,
        brainEntryId: privateEntry,
        label: 'Headcount cost',
      }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      revokeSharedMetric(h.db, h.org.owner, { groupId: h.group.id, sharedMetricId: shared.id }),
      'NOT_FOUND',
    );
  });

  it('Revoking a shared metric removes access at once', async () => {
    const member = h.members[1]!;
    const brain = await writeBrain(h, member.owner, [metric('Cash conversion days')]);
    const shared = await shareMetric(h.db, member.admin, {
      groupId: h.group.id,
      brainEntryId: brain.entryIds[0]!,
      label: 'Cash conversion',
    });
    const ownerSees = async () =>
      (await listSharedMetrics(h.db, h.org.owner, { groupId: h.group.id })).some(
        (m) => m.id === shared.id,
      );
    const ownerRows = () =>
      withActor(h.db, h.org.owner, async (tx) => ({
        metrics: (
          await tx
            .select({ id: schema.sharedMetrics.id })
            .from(schema.sharedMetrics)
            .where(eq(schema.sharedMetrics.id, shared.id))
        ).length,
        values: (
          await tx
            .select({ asOf: schema.sharedMetricValues.asOf })
            .from(schema.sharedMetricValues)
            .where(eq(schema.sharedMetricValues.sharedMetricId, shared.id))
        ).length,
      }));
    expect(await ownerSees()).toBe(true);
    expect(await ownerRows()).toEqual({ metrics: 1, values: 1 });

    // A viewer cannot stop sharing; the member's owner can.
    await expectPlaybookError(
      revokeSharedMetric(h.db, member.viewer, { groupId: h.group.id, sharedMetricId: shared.id }),
      'FORBIDDEN',
    );
    const revoked = await revokeSharedMetric(h.db, member.owner, {
      groupId: h.group.id,
      sharedMetricId: shared.id,
    });
    expect(revoked.revoked).toBe(true);

    // At once: no service, and no direct read, shows the metric or its values to the owner.
    expect(await ownerSees()).toBe(false);
    expect(await ownerRows()).toEqual({ metrics: 0, values: 0 });
    // The member no longer lists it either.
    expect(
      (await listSharedMetrics(h.db, member.owner, { groupId: h.group.id })).map((m) => m.id),
    ).not.toContain(shared.id);

    // Both changes are in the member's audit log.
    const audit = (await h.auditRows({ action: 'metrics.share' })).filter(
      (r) =>
        r.org_id === member.id &&
        (r.resource_id === shared.id || r.details.sharedMetricId === shared.id),
    );
    expect(audit.map((r) => [r.actor_id, r.result])).toEqual([
      [member.admin.id, 'allowed'],
      [member.viewer.id, 'denied'],
      [member.owner.id, 'allowed'],
    ]);
  });

  it('A recommendation notifies every member', async () => {
    const source = await publishSource(h, { visibility: 'shared', name: 'Recommended playbook' });
    await h.share(source.repository.id);
    const [taker] = h.members as [(typeof h.members)[0]];
    const forkId = await h.forkInto(taker.editor, source.repository.id, source.r10.id);
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Pace', 'Move faster.')],
    });
    const r11 = await release(h, source, '1.1');
    const before = (await h.notifications('portfolio.update-recommended')).length;

    const recommendation = await recommendUpdate(h.db, h.org.owner, {
      groupId: h.group.id,
      repositoryId: source.repository.id,
      releaseId: r11.id,
      message: 'Please take 1.1 before the board meeting.',
    });
    expect(recommendation).toMatchObject({
      repositoryId: source.repository.id,
      releaseId: r11.id,
      version: '1.1',
      message: 'Please take 1.1 before the board meeting.',
    });

    const rows = (await h.notifications('portfolio.update-recommended')).slice(before);
    // Every active member: its owners and admins, in its own organisation.
    const expected = h.members.flatMap((m) => [
      [m.id, m.owner.id],
      [m.id, m.admin.id],
    ]);
    expect(rows.map((r) => [r.org_id, r.user_id]).sort()).toEqual(expected.sort());
    // Nobody else: not the invited company, the bystander or the fund itself.
    const reached = new Set(rows.map((r) => r.org_id));
    for (const orgId of [h.invited.id, h.bystander.id, h.org.id])
      expect(reached.has(orgId)).toBe(false);
    for (const row of rows) {
      expect(row.title).toMatch(/recommends Recommended playbook 1\.1$/);
      expect(row.subject_kind).toBe('group');
      // Only the outside fields travel; the message stays in the portfolio.
      for (const key of Object.keys(row.payload))
        expect(OUTSIDE_FIELDS['portfolio.update-recommended']).toContain(key);
      expect(JSON.stringify(row.payload)).not.toContain('board meeting');
    }
    // And by email.
    await expect.poll(() => emailCount(`${taker.owner.id}@example.test`)).toBeGreaterThan(0);

    // A member reads the recommendation with its message and whether its fork took it.
    const seen = await listUpdateRecommendations(h.db, taker.viewer, { groupId: h.group.id });
    expect(seen[0]).toMatchObject({
      id: recommendation.id,
      repositoryName: 'Recommended playbook',
      version: '1.1',
      message: 'Please take 1.1 before the board meeting.',
      ownFork: { repositoryId: forkId, currentRelease: '1.0', taken: false },
    });
    const other = await listUpdateRecommendations(h.db, h.members[3]!.owner, {
      groupId: h.group.id,
    });
    expect(other[0]).toMatchObject({ id: recommendation.id });
    expect(other[0]!.ownFork).toBeUndefined();
    // The invited company has not joined: the recommendation is not there for it.
    await expectPlaybookError(
      listUpdateRecommendations(h.db, h.invited.owner, { groupId: h.group.id }),
      'NOT_FOUND',
    );
    const stored = await withActor(h.db, h.org.owner, (tx) =>
      tx
        .select({ id: schema.updateRecommendations.id })
        .from(schema.updateRecommendations)
        .where(
          and(
            eq(schema.updateRecommendations.groupId, h.group.id),
            eq(schema.updateRecommendations.releaseId, r11.id),
          ),
        ),
    );
    expect(stored).toHaveLength(1);
  });
});
