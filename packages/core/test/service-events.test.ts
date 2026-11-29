/**
 * defineService event emission: events emitted during act are handed to the registered delivery
 * handler only after the transaction commits, never when the call fails, and a failed delivery is
 * audited without undoing the action or reaching the caller.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PlaybookError, type PlaybookEvent } from '@playbook/contracts';
import { schema, withActor, type Transaction } from '@playbook/db';
import {
  deliverEvents,
  defineService,
  setEventDelivery,
  type AccessResource,
  type EventDelivery,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let owner: Awaited<ReturnType<Harness['createMember']>>;
let repositoryId: string;

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
  repositoryId = await h.createRepository(orgId, owner.id);
});

afterEach(() => {
  setEventDelivery(deliverEvents);
});

afterAll(async () => {
  await h?.close();
});

async function loadRepository(tx: Transaction, id: string): Promise<AccessResource | null> {
  const [row] = await tx
    .select({ id: schema.repositories.id, orgId: schema.repositories.orgId })
    .from(schema.repositories)
    .where(eq(schema.repositories.id, id))
    .limit(1);
  return row ? { kind: 'repository', id: row.id, orgId: row.orgId } : null;
}

/** Renames the repository and emits an event; fails after emitting when asked to. */
const rename = defineService<
  { repositoryId: string; name: string; fail?: boolean },
  AccessResource,
  { id: string; event: PlaybookEvent }
>({
  action: 'repo.update-settings',
  input: {
    type: 'object',
    required: ['repositoryId', 'name'],
    additionalProperties: false,
    properties: {
      repositoryId: { type: 'string', format: 'uuid' },
      name: { type: 'string' },
      fail: { type: 'boolean' },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, input, resource, emit }) => {
    await tx
      .update(schema.repositories)
      .set({ name: input.name })
      .where(eq(schema.repositories.id, resource.id));
    const event = emit({
      name: 'release.published',
      subject: { kind: 'repository', id: resource.id },
      payload: { repositoryId: resource.id, repositoryName: input.name },
    });
    if (input.fail) throw new PlaybookError('VALIDATION_FAILED');
    return { id: resource.id, event };
  },
});

async function nameOf(id: string): Promise<string> {
  return withActor(h.db, owner, async (tx) => {
    const [row] = await tx
      .select({ name: schema.repositories.name })
      .from(schema.repositories)
      .where(eq(schema.repositories.id, id));
    return row!.name;
  });
}

describe('defineService events', () => {
  it('delivers an emitted event only after the transaction commits, with its id, time and organisation filled in', async () => {
    const seen: { events: PlaybookEvent[]; nameThen: string; actor: unknown; db: unknown }[] = [];
    const handler: EventDelivery = async (db, actor, events) => {
      // A fresh transaction already sees the committed change.
      seen.push({ events, nameThen: await nameOf(repositoryId), actor, db });
    };
    setEventDelivery(handler);

    const out = await rename(h.db, owner, { repositoryId, name: 'Renamed once' });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.nameThen).toBe('Renamed once');
    expect(seen[0]!.actor).toEqual(owner);
    expect(seen[0]!.db).toBe(h.db);
    expect(seen[0]!.events).toEqual([out.event]);
    expect(out.event).toMatchObject({
      name: 'release.published',
      orgId,
      subject: { kind: 'repository', id: repositoryId },
      payload: { repositoryId, repositoryName: 'Renamed once' },
    });
    expect(out.event.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(out.event.occurredAt))).toBe(false);
  });

  it('delivers nothing when the call fails after emitting', async () => {
    const seen: PlaybookEvent[] = [];
    setEventDelivery(async (_db, _actor, events) => {
      seen.push(...events);
    });
    await expectPlaybookError(
      rename(h.db, owner, { repositoryId, name: 'Never saved', fail: true }),
      'VALIDATION_FAILED',
    );
    expect(seen).toEqual([]);
    expect(await nameOf(repositoryId)).not.toBe('Never saved');
    // A refused call delivers nothing either.
    const viewer = await h.createMember(orgId, 'viewer');
    await expectPlaybookError(rename(h.db, viewer, { repositoryId, name: 'Refused' }), 'FORBIDDEN');
    expect(seen).toEqual([]);
  });

  it('a failed delivery is audited and does not undo the action or reach the caller', async () => {
    setEventDelivery(async () => {
      throw new PlaybookError('INTERNAL', { message: 'The mail server is down.' });
    });
    const out = await rename(h.db, owner, { repositoryId, name: 'Saved anyway' });
    expect(out.id).toBe(repositoryId);
    expect(await nameOf(repositoryId)).toBe('Saved anyway');
    const failures = (await h.auditRows({ action: 'notification.deliver' })).filter(
      (r) => r.resource_id === repositoryId && r.result === 'failed',
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]!.details).toMatchObject({ code: 'INTERNAL', events: ['release.published'] });
    // The action's own audit row stands.
    expect(
      (await h.auditRows({ action: 'repo.update-settings' })).some(
        (r) => r.resource_id === repositoryId && r.result === 'allowed',
      ),
    ).toBe(true);
  });

  it('with no handler registered, events are simply not delivered', async () => {
    setEventDelivery(null);
    const out = await rename(h.db, owner, { repositoryId, name: `Quiet ${randomUUID()}` });
    expect(out.id).toBe(repositoryId);
  });
});
