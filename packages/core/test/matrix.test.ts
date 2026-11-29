/**
 * Every cell of the permission permission matrix (every action × 8 principals), decided by can()
 * for real members, agents, readers and operators, with each cell tried on the actor's own item and
 * on someone else's, so O and N cells are exercised both ways. Composites are covered here and in
 * their own test below.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACTIONS,
  AGENT_FORBIDDEN,
  COMPOSITE_ACTIONS,
  ORG_ROLES,
  PERMISSION_MATRIX,
  PRINCIPALS,
  decisionFor,
  scopeFor,
  type Action,
  type Actor,
  type OrgRole,
  type Principal,
} from '@playbook/contracts';
import { withActor } from '@playbook/db';
import { can, type AccessResource } from '../src/index.js';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
let orgA: string;
let orgB: string;
let operatorOrg: string;
let publicRepository: string;
let someoneElse: string;
const roleActors = {} as Record<OrgRole, Actor>;
let agent: Actor;
let reader: Actor;
let operator: Actor;
let readerViewer: Actor;
let readerEditor: Actor;

beforeAll(async () => {
  h = await createHarness();
  orgA = await h.createOrganisation({ name: 'Alpha' });
  orgB = await h.createOrganisation({ name: 'Bravo' });
  operatorOrg = await h.createOrganisation({ name: 'Playbook staff', operator: true });
  for (const role of ORG_ROLES) roleActors[role] = await h.createMember(orgA, role);
  someoneElse = (await h.createMember(orgA, 'editor')).id;
  // An agent whose ceiling (approver) is below the owner it acts for: the agent column decides.
  const agentId = await h.createAgent(orgA, roleActors.owner.id, 'approver');
  agent = { kind: 'agent', id: agentId, orgId: orgA, onBehalfOf: roleActors.owner.id };
  reader = await h.createMember(orgB, 'owner');
  readerViewer = await h.createMember(orgB, 'viewer');
  readerEditor = await h.createMember(orgB, 'editor');
  operator = await h.createMember(operatorOrg, 'owner');
  publicRepository = await h.createRepository(orgA, roleActors.owner.id, { visibility: 'public' });
});

afterAll(async () => {
  await h.close();
});

type Expected = { allowed: true } | { allowed: false; code: string };

/** The resource for a principal's own item, or someone else's. */
function resourceFor(principal: Principal, action: Action, own: boolean): AccessResource {
  const kind = action.split('.')[0]!;
  const base = { kind, id: publicRepository };
  if (principal === 'reader')
    return own
      ? { ...base, orgId: orgA, createdBy: reader.id, contributorOrgId: orgB }
      : { ...base, orgId: orgA, createdBy: someoneElse };
  if (principal === 'operator') {
    const orgId = action.startsWith('operator.') ? null : orgA;
    return { ...base, orgId, createdBy: own ? operator.id : someoneElse };
  }
  if (principal === 'agent')
    return own
      ? { ...base, orgId: orgA, ownedBy: agent.id, createdBy: agent.id }
      : { ...base, orgId: orgA, createdBy: someoneElse };
  return { ...base, orgId: orgA, createdBy: own ? roleActors[principal].id : someoneElse };
}

function actorFor(principal: Principal): Actor {
  if (principal === 'agent') return agent;
  if (principal === 'reader') return reader;
  if (principal === 'operator') return operator;
  return roleActors[principal];
}

const isRead = (action: Action) => scopeFor(action) === 'read';
const refused = (action: Action, code: string): Expected => ({
  allowed: false,
  code: isRead(action) ? 'NOT_FOUND' : code,
});

/** What the matrix says for a principal, on its own item or someone else's. */
function expectedFor(action: Action, principal: Principal, own: boolean): Expected {
  // The operator column applies to operator.* actions only. Elsewhere an operator is an ordinary
  // outsider (a reader here): being an operator grants nothing on company content.
  if (principal === 'operator' && !action.startsWith('operator.'))
    return expectedFor(action, 'reader', own);
  if (principal === 'agent' && AGENT_FORBIDDEN.includes(action))
    return refused(action, 'AGENT_NOT_ALLOWED');
  const cell = decisionFor(action, principal);
  const personCell = principal === 'agent' ? decisionFor(action, 'approver') : cell;
  switch (cell) {
    case 'A':
      return { allowed: true };
    case 'D':
      return refused(
        action,
        principal === 'agent' && personCell !== 'D' ? 'AGENT_NOT_ALLOWED' : 'FORBIDDEN',
      );
    case 'O':
      return own ? { allowed: true } : refused(action, 'FORBIDDEN');
    case 'N':
      return own ? refused(action, 'SELF_APPROVAL_NOT_ALLOWED') : { allowed: true };
  }
}

describe('permission matrix', () => {
  it('a generated test covers every action and principal in the permission matrix (74 × 8), against real organisations, members and agents, including O and N cells and composites', async () => {
    expect(ACTIONS).toHaveLength(74);
    expect(PRINCIPALS).toHaveLength(8);
    const failures: string[] = [];
    let cells = 0;
    for (const principal of PRINCIPALS) {
      const actor = actorFor(principal);
      await withActor(h.db, actor, async (tx) => {
        for (const action of ACTIONS) {
          cells += 1;
          for (const own of [true, false]) {
            const expected = expectedFor(action, principal, own);
            const decision = await can(tx, actor, action, resourceFor(principal, action, own));
            const label = `${action} / ${principal} (${own ? 'own item' : "someone else's"}, cell ${decisionFor(action, principal)})`;
            if (decision.allowed !== expected.allowed)
              failures.push(`${label}: expected ${expected.allowed ? 'allow' : 'deny'}`);
            else if (!expected.allowed && decision.code !== expected.code)
              failures.push(`${label}: expected ${expected.code}, got ${decision.code}`);
            if (principal === 'operator' && decision.principal) {
              const operatorColumn = decision.principal.actingAs === 'operator';
              if (operatorColumn !== action.startsWith('operator.'))
                failures.push(`${label}: operator column used for a non-operator action`);
            }
          }
        }
      });
    }
    expect(cells).toBe(74 * 8);
    expect(Object.keys(PERMISSION_MATRIX)).toHaveLength(74);
    expect(failures).toEqual([]);

    // Composites: the second action is decided in the actor's own organisation.
    const fork = (actor: Actor) =>
      withActor(h.db, actor, (tx) =>
        can(tx, actor, 'repo.fork', { kind: 'repo', id: publicRepository, orgId: orgA }),
      );
    expect(COMPOSITE_ACTIONS['repo.fork']).toEqual(['repo.create']);
    expect((await fork(reader)).allowed).toBe(true);
    expect(await fork(readerEditor)).toMatchObject({ allowed: true });
    // The reader column allows repo.fork, but a viewer cannot create repositories at home.
    expect(await fork(readerViewer)).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
  });

  it('composites need the second action in the actor’s own organisation, for agents too', async () => {
    const viewerAgentId = await h.createAgent(orgB, reader.id, 'viewer');
    const viewerAgent: Actor = {
      kind: 'agent',
      id: viewerAgentId,
      orgId: orgB,
      onBehalfOf: reader.id,
    };
    const editorAgentId = await h.createAgent(orgB, reader.id, 'editor');
    const editorAgent: Actor = {
      kind: 'agent',
      id: editorAgentId,
      orgId: orgB,
      onBehalfOf: reader.id,
    };
    const source = { kind: 'repo', id: publicRepository, orgId: orgA };
    const decide = (actor: Actor, action: Action, resource: AccessResource) =>
      withActor(h.db, actor, (tx) => can(tx, actor, action, resource));
    expect(await decide(editorAgent, 'repo.fork', source)).toMatchObject({ allowed: true });
    expect(await decide(viewerAgent, 'repo.fork', source)).toMatchObject({
      allowed: false,
      code: 'FORBIDDEN',
    });
    // contribution.create needs cr.create at home: an editor may, a viewer may not.
    const fork = { kind: 'repo', id: randomUUID(), orgId: orgB };
    expect(await decide(readerEditor, 'contribution.create', fork)).toMatchObject({
      allowed: true,
    });
    expect(await decide(readerViewer, 'contribution.create', fork)).toMatchObject({
      allowed: false,
      code: 'FORBIDDEN',
    });
  });

  it('token scopes limit a decision to the scopes the token carries', async () => {
    const editor = roleActors.editor;
    const resource = { kind: 'draft', id: publicRepository, orgId: orgA };
    const decide = (action: Action, scopes: ('read' | 'write' | 'automations' | 'admin')[]) =>
      withActor(h.db, editor, (tx) => can(tx, editor, action, resource, { tokenScopes: scopes }));
    expect(await decide('draft.create', ['read', 'write'])).toMatchObject({ allowed: true });
    expect(await decide('draft.create', ['read'])).toMatchObject({
      allowed: false,
      code: 'FORBIDDEN',
    });
    expect(await decide('repo.view', ['write'])).toMatchObject({
      allowed: false,
      code: 'NOT_FOUND',
    });
    expect(await decide('automation.edit', ['write'])).toMatchObject({ allowed: false });
    expect(await decide('automation.edit', ['automations'])).toMatchObject({ allowed: true });
    // repo.fork's composite repo.create is a write as well.
    const fork = await withActor(h.db, reader, (tx) =>
      can(
        tx,
        reader,
        'repo.fork',
        { kind: 'repo', id: publicRepository, orgId: orgA },
        {
          tokenScopes: ['read'],
        },
      ),
    );
    expect(fork).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
  });

  it('an actor who is not a member of its organisation, or a system actor, is never allowed', async () => {
    const stranger: Actor = { kind: 'user', id: randomUUID(), orgId: orgA };
    const resource = { kind: 'repo', id: publicRepository, orgId: orgA };
    expect(
      await withActor(h.db, stranger, (tx) => can(tx, stranger, 'repo.view', resource)),
    ).toMatchObject({ allowed: false, code: 'NOT_FOUND' });
    const system: Actor = { kind: 'system', id: 'scheduler', orgId: orgA };
    expect(
      await withActor(h.db, system, (tx) => can(tx, system, 'repo.update-settings', resource)),
    ).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
    expect(
      await withActor(h.db, roleActors.owner, (tx) => can(tx, roleActors.owner, 'repo.view', null)),
    ).toMatchObject({ allowed: false, code: 'NOT_FOUND' });
  });
});
