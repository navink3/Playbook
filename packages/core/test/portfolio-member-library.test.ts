/**
 * A portfolio's active member companies list its library, the repositories the owner shares with
 * the portfolio. Invited and departed members, and companies outside the portfolio, get NOT_FOUND,
 * and the database helper gives them nothing. Failed before the change (members got NOT_FOUND).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Actor } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import { listPortfolioLibrary, removeGroupMember } from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { publishSource } from './forks-fixtures.js';
import { createPortfolioHarness, type PortfolioHarness } from './portfolio-fixtures.js';

let h: PortfolioHarness;
let sharedId: string;

beforeAll(async () => {
  h = await createPortfolioHarness('Member library fund');
  const source = await publishSource(h, { name: 'Member library playbook', visibility: 'shared' });
  await h.share(source.repository.id);
  sharedId = source.repository.id;
  // Shared with nobody: never in the library.
  await publishSource(h, { name: 'Unshared playbook', visibility: 'shared' });
});
afterAll(async () => {
  await h?.close();
});

async function helperRows(actor: Actor): Promise<string[]> {
  return withActor(h.db, actor, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`SELECT public.rls_group_library(${h.group.id}) AS id`,
    );
    return rows.rows.map((r) => r.id);
  });
}

describe('the portfolio library for members', () => {
  it('an active member lists the library, with the latest release', async () => {
    const member = h.members[0]!;
    const library = await listPortfolioLibrary(h.db, member.viewer, { groupId: h.group.id });
    expect(library.map((x) => [x.repository.id, x.latestRelease?.version ?? null])).toEqual([
      [sharedId, '1.0'],
    ]);
    expect(await helperRows(member.viewer)).toEqual([sharedId]);
  });

  it('the owner still lists the same library', async () => {
    const library = await listPortfolioLibrary(h.db, h.org.viewer, { groupId: h.group.id });
    expect(library.map((x) => x.repository.id)).toEqual([sharedId]);
  });

  it('a company outside the portfolio and an invited one get nothing', async () => {
    for (const actor of [h.bystander.owner, h.invited.owner]) {
      await expectPlaybookError(
        listPortfolioLibrary(h.db, actor, { groupId: h.group.id }),
        'NOT_FOUND',
      );
      expect(await helperRows(actor)).toEqual([]);
    }
  });

  it('a member that left, or was removed, gets nothing', async () => {
    const left = h.members[1]!;
    const removed = h.members[2]!;
    await removeGroupMember(h.db, left.owner, { groupId: h.group.id, memberOrgId: left.id });
    await removeGroupMember(h.db, h.org.owner, { groupId: h.group.id, memberOrgId: removed.id });
    for (const actor of [left.owner, removed.owner]) {
      await expectPlaybookError(
        listPortfolioLibrary(h.db, actor, { groupId: h.group.id }),
        'NOT_FOUND',
      );
      expect(await helperRows(actor)).toEqual([]);
    }
  });
});
