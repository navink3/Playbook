/**
 * WP-21 acceptance test 1: every mapped operation passes its contract test.
 *
 * The tests are generated from the OpenAPI document: for each operation, its method, path
 * template and documented responses come from packages/contracts/api/openapi.yaml. A scenario
 * supplies the parameters and body that make sense in one shared world (two companies, an
 * operator, a repository with releases, a fork, change requests, data and connections), sends the
 * request through the same handler the route uses, and checks the status is the documented
 * success and the body matches that response's schema. Every mapped operation must have a
 * scenario; every operation not mapped yet must answer NOT_FOUND in the standard error shape.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AutomationSpec, ConnectorDefinition } from '@hub/contracts';
import { seedCatalogue } from '@hub/connectors';
import { ScriptedProvider, createAiGateway } from '@hub/ai';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import {
  ADAPTATION_PURPOSE,
  EXTRACTION_PURPOSE,
  GENERATION_PURPOSE,
  OPPORTUNITY_PURPOSE,
  activateAutomation,
  addShare,
  approveAutomation,
  createAutomation,
  createDraft,
  createRelease,
  createRepository,
  inviteGroupMember,
  notify,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  saveReport,
  respondToGroupInvitation,
  saveVersion,
  setAiGateway,
  startRun,
  stopJobQueue,
  testRunAutomation,
  updateRepository,
} from '@hub/core';
import { createDatabase } from '@hub/db';
import { MAPPED_OPERATIONS } from './areas';
import { handleApiRequest } from './handler';
import { apiOperations, deref, operationById, type ApiOperation } from './openapi';
import {
  createApiHarness,
  textUpload,
  type ApiHarness,
  type Organisation,
} from './testing/harness';
import type { ApiDatabase } from './types';
import { responseIssues } from './validation';

const run = randomBytes(3).toString('hex');
// Connector settings are named after the app (security review S-02).
const OAUTH_SETTING = `CONNECTOR_API_TEST_OAUTH_${run.toUpperCase()}`;

const OAUTH_DEFINITION: ConnectorDefinition = {
  id: `api-test-oauth-${run}`,
  version: 1,
  name: 'API test OAuth app',
  category: 'other',
  description: 'An app used only in the API tests, signed in to with OAuth 2.',
  status: 'available',
  auth: {
    kind: 'oauth2',
    authorizeUrl: 'https://auth.api-test.example/authorize',
    tokenUrl: 'https://auth.api-test.example/token',
    scopes: ['profile.read'],
    clientIdSetting: `${OAUTH_SETTING}_CLIENT_ID`,
    clientSecretSetting: `${OAUTH_SETTING}_CLIENT_SECRET`,
  },
  baseUrl: 'https://api.api-test.example',
  tools: [
    {
      id: 'who-am-i',
      name: 'Who am I',
      description: 'The signed-in person.',
      risk: 'read',
      input: { fields: [] },
      output: { fields: [{ key: 'name', label: 'Name', kind: 'text', required: true }] },
      operation: { kind: 'http', method: 'GET', path: '/me' },
    },
  ],
};

/** Everything scenarios create and later scenarios use. */
interface World {
  a: Organisation;
  b: Organisation;
  operator: Organisation;
  tokens: Record<string, string>;
  session: string;
  spareMemberUserId: string;
  ids: Record<string, string>;
  numbers: Record<string, number>;
  lists: Record<string, string[]>;
}

interface Scenario {
  operationId: string;
  /** Distinguishes a second scenario for the same operation. */
  label?: string;
  /** Token key in world.tokens; none for public calls. */
  as?: string;
  cookie?: boolean;
  path?: (w: World) => Record<string, string | number>;
  query?: (w: World) => Record<string, string>;
  body?: (w: World) => unknown;
  form?: (w: World) => FormData;
  before?: (w: World, h: ApiHarness) => Promise<void>;
  then?: (body: Record<string, unknown>, w: World) => void;
}

type Schema = Record<string, unknown>;

/** A schema's declared properties and items, through $ref, allOf, oneOf and anyOf. */
function shapeOf(schema: unknown): { properties?: Schema; items?: unknown; open: boolean } {
  const s = deref<Schema>(schema) ?? {};
  let properties = s.properties ? { ...(s.properties as Schema) } : undefined;
  let items = s.items;
  // Objects that allow any property (entry data, source references) are not looked into.
  let open = s.additionalProperties === true || Object.keys(s).length === 0;
  for (const key of ['allOf', 'oneOf', 'anyOf'])
    for (const branch of (s[key] as unknown[] | undefined) ?? []) {
      const inner = shapeOf(branch);
      if (inner.properties) properties = { ...(properties ?? {}), ...inner.properties };
      items ??= inner.items;
      open ||= inner.open && (deref<Schema>(branch) ?? {}).type !== 'null';
    }
  return { ...(properties ? { properties } : {}), ...(items ? { items } : {}), open };
}

/**
 * Fields of a body its documented schema does not declare, as JSON Pointers: what programs could
 * not rely on (change requests 026 C and 030 B).
 */
function undeclaredFields(schema: unknown, value: unknown, at = ''): string[] {
  if (value === null || typeof value !== 'object') return [];
  const shape = shapeOf(schema);
  if (Array.isArray(value))
    return shape.items
      ? value.flatMap((v, i) => undeclaredFields(shape.items, v, `${at}/${i}`))
      : [];
  if (shape.open) return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) =>
    shape.properties && key in shape.properties
      ? undeclaredFields(shape.properties[key], inner, `${at}/${key}`)
      : [`${at}/${key}`],
  );
}

/** Every field of the operation's success body (or of the part `within` matches) is declared in C9. */
function expectAllDeclared(operationId: string, body: unknown, within?: RegExp) {
  const fields = undeclaredFields(operationById(operationId).success!.schema, body);
  expect(within ? fields.filter((f) => within.test(f)) : fields).toEqual([]);
}

const principle = (name: string) => ({
  typeId: 'hub.principle',
  typeVersion: 1,
  data: { name, statement: `${name}: why it matters.` },
});

/** Writes a draft with one principle and saves it, through core, for scenarios that need one. */
async function savedDraft(
  h: ApiHarness,
  w: World,
  key: string,
  as: 'editor',
  repositoryKey: string,
) {
  const actor = w.a[as];
  const repositoryId = w.ids[repositoryKey]!;
  const draft = await createDraft(h.db, actor, { repositoryId, title: key });
  await putDraftEntry(h.db, actor, {
    repositoryId,
    draftId: draft.id,
    entry: { typeId: 'hub.principle', data: { name: key, statement: `${key} in brief.` } },
  });
  await saveVersion(h.db, actor, { repositoryId, draftId: draft.id, message: key });
  w.ids[key] = draft.id;
}

const CSV = 'Region,Revenue\nNorth,1200\nSouth,900\n';

const DECISION_ANSWER =
  'When a customer asks for a discount above 10%, the sales director must approve it. Otherwise the account manager decides.';

/** What the scripted model proposes from the interview: two entries citing the answer. */
const EXTRACTED = {
  items: [
    {
      typeId: 'hub.decision-rule',
      data: {
        name: 'Approve large discounts',
        when: 'A customer asks for a discount above 10%.',
        then: 'The sales director approves it.',
      },
      citations: [{ sourceId: 'source-1', quote: 'the sales director must approve it.' }],
    },
    {
      typeId: 'hub.decision-rule',
      data: {
        name: 'Small discounts',
        when: 'A discount of 10% or less.',
        then: 'The account manager decides.',
      },
      citations: [{ sourceId: 'source-1', quote: 'Otherwise the account manager decides.' }],
    },
  ],
};
const csv = (name = 'sales.csv') => textUpload(name, CSV);

const SCENARIOS: Scenario[] = [
  // ------------------------------------------------------------ platform
  { operationId: 'getHealth' },
  { operationId: 'listEntryTypes', as: 'aEditor', query: () => ({ repositoryKind: 'knowledge' }) },
  {
    operationId: 'getEntryType',
    as: 'aEditor',
    path: () => ({ typeId: 'hub.principle', version: 1 }),
  },
  { operationId: 'listUnits', as: 'aEditor', query: () => ({ limit: '5' }) },
  { operationId: 'listIndustries', as: 'aEditor', query: () => ({ limit: '10' }) },

  // ------------------------------------------------------------ identity
  { operationId: 'getMe', as: 'aOwner' },
  { operationId: 'getMe', label: 'with a session', cookie: true },
  { operationId: 'listMyOrganisations', as: 'aOwner' },
  {
    operationId: 'createOrganisation',
    as: 'aOwner',
    body: () => ({ name: 'Second company', slug: `second-${run}` }),
  },
  { operationId: 'getOrganisation', as: 'aViewer', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'updateOrganisation',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({ publisherBio: 'Finance playbooks for growing companies.' }),
  },
  {
    operationId: 'listMembers',
    as: 'aViewer',
    path: (w) => ({ orgId: w.a.id }),
    then: (body, w) => {
      const items = body.items as { id: string; userId: string }[];
      w.ids.spareMember = items.find((m) => m.userId === w.spareMemberUserId)!.id;
    },
  },
  {
    operationId: 'inviteMember',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({ email: `wp21-invite-${run}@example.test`, role: 'viewer' }),
  },
  { operationId: 'listInvitations', as: 'aOwner', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'changeMemberRole',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id, memberId: w.ids.spareMember! }),
    body: () => ({ role: 'viewer' }),
  },
  {
    operationId: 'removeMember',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id, memberId: w.ids.spareMember! }),
  },

  // ------------------------------------------------------------ portfolios
  {
    operationId: 'createGroup',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({ kind: 'portfolio', name: 'Fund I companies' }),
    then: (body, w) => {
      w.ids.group = body.id as string;
    },
  },
  { operationId: 'listGroups', as: 'aOwner', path: (w) => ({ orgId: w.a.id }) },
  { operationId: 'getGroup', as: 'aOwner', path: (w) => ({ groupId: w.ids.group! }) },
  {
    operationId: 'inviteGroupMember',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    body: (w) => ({ orgSlug: w.b.slug }),
  },
  {
    operationId: 'respondToGroupInvitation',
    as: 'bOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    body: () => ({ accept: true }),
  },
  {
    operationId: 'removeGroupMember',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group!, memberOrgId: w.b.id }),
  },

  // ------------------------------------------------------------ access
  {
    operationId: 'createAgent',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({ name: 'Claude Code', description: 'Drafts playbook changes' }),
    then: (body, w) => {
      w.ids.agent = body.id as string;
    },
  },
  { operationId: 'listAgents', as: 'aViewer', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'createToken',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: (w) => ({
      name: 'Claude Code on my laptop',
      scopes: ['read', 'write'],
      agentId: w.ids.agent,
    }),
    then: (body, w) => {
      w.ids.token = (body.token as { id: string }).id;
      expect(body.secret).toMatch(/^hub_/);
    },
  },
  { operationId: 'listTokens', as: 'aOwner', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'revokeToken',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id, tokenId: w.ids.token! }),
  },
  {
    operationId: 'disableAgent',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id, agentId: w.ids.agent! }),
  },

  // ------------------------------------------------------------ repositories
  {
    operationId: 'createRepository',
    as: 'aEditor',
    body: () => ({ name: 'Working capital in 90 days', slug: `working-capital-${run}` }),
    then: (body, w) => {
      w.ids.repository = body.id as string;
    },
  },
  {
    operationId: 'getRepository',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'updateRepository',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ summary: 'Release cash tied up in stock and debtors.' }),
  },
  { operationId: 'listRepositories', as: 'aViewer', query: () => ({ kind: 'knowledge' }) },
  {
    operationId: 'createDraft',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ title: 'First principles' }),
    then: (body, w) => {
      w.ids.draft = body.id as string;
      w.ids.entry = randomUUID();
    },
  },
  {
    operationId: 'putDraftEntry',
    as: 'aEditor',
    path: (w) => ({
      repositoryId: w.ids.repository!,
      draftId: w.ids.draft!,
      entryId: w.ids.entry!,
    }),
    body: () => principle('Cash before profit'),
  },
  {
    operationId: 'getDraft',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository!, draftId: w.ids.draft! }),
  },
  { operationId: 'listDrafts', as: 'aEditor', path: (w) => ({ repositoryId: w.ids.repository! }) },
  {
    operationId: 'saveVersion',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository!, draftId: w.ids.draft! }),
    body: () => ({ message: 'Added the first principle' }),
  },
  {
    operationId: 'publishDraft',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository!, draftId: w.ids.draft! }),
    then: (body, w) => {
      w.ids.mainVersion = body.id as string;
    },
  },
  {
    operationId: 'listEntries',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    query: () => ({ withAuthorship: 'true', withProvenance: 'true' }),
    then: (body) => {
      for (const item of body.items as Record<string, unknown>[])
        expect(item).toMatchObject({ basis: expect.any(String), sources: expect.any(Array) });
    },
  },
  {
    operationId: 'getEntry',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, entryId: w.ids.entry! }),
  },
  {
    operationId: 'getEntryHistory',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, entryId: w.ids.entry! }),
  },
  {
    operationId: 'listVersions',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    then: (body, w) => {
      const items = body.items as { id: string }[];
      w.ids.firstVersion = items[items.length - 1]!.id;
    },
  },
  {
    operationId: 'getVersion',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, versionId: w.ids.mainVersion! }),
  },
  {
    operationId: 'compareVersions',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    query: (w) => ({ from: w.ids.firstVersion!, to: w.ids.mainVersion! }),
  },
  {
    operationId: 'listContributors',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'createRelease',
    as: 'aApprover',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ version: '1.0', notes: 'First release.' }),
    then: (body, w) => {
      w.ids.release10 = body.id as string;
    },
  },
  {
    operationId: 'listReleases',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'getRelease',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, releaseId: w.ids.release10! }),
  },
  {
    operationId: 'setVisibility',
    label: 'shared',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ visibility: 'shared' }),
  },
  {
    operationId: 'addShare',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: (w) => ({ granteeKind: 'organisation', granteeId: w.b.id }),
  },
  { operationId: 'listShares', as: 'aOwner', path: (w) => ({ repositoryId: w.ids.repository! }) },
  {
    operationId: 'removeShare',
    as: 'aOwner',
    path: (w) => ({
      repositoryId: w.ids.repository!,
      granteeKind: 'organisation',
      granteeId: w.b.id,
    }),
  },
  {
    operationId: 'setVisibility',
    label: 'public',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ visibility: 'public' }),
  },
  {
    operationId: 'removeDraftEntry',
    as: 'aEditor',
    before: (w, h) => savedDraft(h, w, 'scratch', 'editor', 'repository'),
    path: (w) => ({
      repositoryId: w.ids.repository!,
      draftId: w.ids.scratch!,
      entryId: w.ids.entry!,
    }),
  },
  {
    operationId: 'deleteDraft',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository!, draftId: w.ids.scratch! }),
  },

  // ------------------------------------------------------------ forks
  {
    operationId: 'forkRepository',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: (w) => ({ releaseId: w.ids.release10, acceptLicence: true }),
    then: (body, w) => {
      w.ids.fork = body.id as string;
    },
  },
  {
    operationId: 'getForkSource',
    as: 'bViewer',
    path: (w) => ({ repositoryId: w.ids.fork! }),
    before: async (w, h) => {
      // The source publishes a second release for the fork to take.
      await savedDraft(h, w, 'second', 'editor', 'repository');
      await publishDraft(h.db, w.a.editor, {
        repositoryId: w.ids.repository!,
        draftId: w.ids.second!,
      });
      const release = await createRelease(h.db, w.a.approver, {
        repositoryId: w.ids.repository!,
        version: '1.1',
      });
      w.ids.release11 = release.id;
    },
  },
  {
    operationId: 'previewUpdate',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork! }),
    body: (w) => ({ toReleaseId: w.ids.release11 }),
    then: (body, w) => {
      w.ids.update = body.updateId as string;
      w.lists.incoming = (body.incoming as { entryId: string }[]).map((c) => c.entryId);
    },
  },
  {
    operationId: 'applyUpdate',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork! }),
    body: (w) => ({
      updateId: w.ids.update,
      decisions: w.lists.incoming!.map((entryId) => ({ entryId, decision: 'accept' })),
    }),
  },

  // ------------------------------------------------------------ change requests
  {
    operationId: 'createChangeRequest',
    as: 'aEditor',
    before: (w, h) => savedDraft(h, w, 'proposal', 'editor', 'repository'),
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: (w) => ({ draftId: w.ids.proposal, title: 'Add a principle on stock' }),
    then: (body, w) => {
      w.numbers.request = body.number as number;
    },
  },
  {
    operationId: 'listChangeRequests',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    query: () => ({ status: 'open' }),
  },
  {
    operationId: 'getChangeRequest',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
  },
  {
    operationId: 'updateChangeRequest',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
    body: () => ({ description: 'Stock ties up more cash than debtors here.' }),
  },
  {
    operationId: 'getChangeRequestChanges',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
  },
  {
    operationId: 'createReview',
    as: 'aApprover',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
    body: () => ({ decision: 'approve', body: 'Clear and correct.' }),
  },
  {
    operationId: 'listReviews',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
  },
  {
    operationId: 'createComment',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
    body: () => ({ body: 'Worth adding an example.' }),
  },
  {
    operationId: 'listComments',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
  },
  {
    operationId: 'acceptChangeRequest',
    as: 'aApprover',
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.request! }),
    body: () => ({}),
  },
  {
    operationId: 'closeChangeRequest',
    as: 'aEditor',
    before: async (w, h) => {
      await savedDraft(h, w, 'withdrawn', 'editor', 'repository');
      const response = await h.call('POST', `/repositories/${w.ids.repository}/change-requests`, {
        token: w.tokens.aEditor!,
        body: { draftId: w.ids.withdrawn, title: 'An idea for later' },
      });
      w.numbers.withdrawn = (response.body as { number: number }).number;
    },
    path: (w) => ({ repositoryId: w.ids.repository!, number: w.numbers.withdrawn! }),
  },
  {
    operationId: 'previewContribution',
    as: 'bEditor',
    before: async (w, h) => {
      await updateRepository(h.db, w.a.owner, {
        repositoryId: w.ids.repository!,
        acceptsContributions: true,
      });
      const draft = await createDraft(h.db, w.b.editor, {
        repositoryId: w.ids.fork!,
        title: 'Ours',
      });
      await putDraftEntry(h.db, w.b.editor, {
        repositoryId: w.ids.fork!,
        draftId: draft.id,
        entryId: w.ids.entry!,
        entry: {
          typeId: 'hub.principle',
          data: {
            name: 'Cash before profit',
            statement: 'Fix the cash cycle before chasing margin.',
          },
        },
      });
      await saveVersion(h.db, w.b.editor, {
        repositoryId: w.ids.fork!,
        draftId: draft.id,
        message: 'Sharper wording',
      });
      await publishDraft(h.db, w.b.editor, { repositoryId: w.ids.fork!, draftId: draft.id });
    },
    path: (w) => ({ repositoryId: w.ids.fork! }),
    body: (w) => ({ entryIds: [w.ids.entry] }),
    then: (body, w) => {
      expect(body.contentId).toMatch(/^[0-9a-f]{64}$/);
      w.ids.contributionContent = body.contentId as string;
    },
  },
  {
    operationId: 'createContribution',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork! }),
    body: (w) => ({
      entryIds: [w.ids.entry],
      title: 'Sharper wording on cash',
      expectedContentId: w.ids.contributionContent,
    }),
  },

  // ------------------------------------------------------------ Company Brain and industry
  { operationId: 'getBrain', as: 'aEditor', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'listMissingInformation',
    as: 'aEditor',
    path: (w) => ({ orgId: w.a.id }),
    query: () => ({ limit: '5' }),
  },
  { operationId: 'listRelationships', as: 'aEditor', path: (w) => ({ orgId: w.a.id }) },
  { operationId: 'listIndustryKnowledge', as: 'aEditor', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'upsertIndustry',
    as: 'operatorOwner',
    path: () => ({ code: `retail.api-test-${run}` }),
    body: () => ({ label: 'API test retail', parent: 'retail' }),
  },

  // ------------------------------------------------------------ data
  {
    operationId: 'uploadFile',
    as: 'aEditor',
    path: (w) => ({ orgId: w.a.id }),
    form: () => textUpload('Margin review.txt', 'Gross margin fell two points in May.'),
    then: (body, w) => {
      w.ids.file = body.id as string;
    },
  },
  {
    operationId: 'listFiles',
    as: 'aViewer',
    path: (w) => ({ orgId: w.a.id }),
    then: (body, w) => {
      expect((body.items as { id: string }[]).map((f) => f.id)).toContain(w.ids.file);
    },
  },
  { operationId: 'getFile', as: 'aViewer', path: (w) => ({ fileId: w.ids.file! }) },
  { operationId: 'downloadFile', as: 'aViewer', path: (w) => ({ fileId: w.ids.file! }) },
  {
    operationId: 'previewDataset',
    as: 'aEditor',
    path: (w) => ({ orgId: w.a.id }),
    form: () => csv(),
  },
  {
    operationId: 'createDataset',
    as: 'aEditor',
    path: (w) => ({ orgId: w.a.id }),
    form: () => {
      const form = csv();
      form.set('name', 'Monthly sales');
      return form;
    },
    then: (body, w) => {
      w.ids.dataset = (body.dataset as { id: string }).id;
    },
  },
  { operationId: 'listDatasets', as: 'aViewer', path: (w) => ({ orgId: w.a.id }) },
  { operationId: 'getDataset', as: 'aViewer', path: (w) => ({ datasetId: w.ids.dataset! }) },
  {
    operationId: 'uploadDatasetVersion',
    as: 'aEditor',
    path: (w) => ({ datasetId: w.ids.dataset! }),
    form: () => csv('sales-june.csv'),
  },
  {
    operationId: 'getDatasetVersion',
    as: 'aViewer',
    path: (w) => ({ datasetId: w.ids.dataset!, version: 1 }),
  },
  {
    operationId: 'listDatasetRows',
    as: 'aViewer',
    path: (w) => ({ datasetId: w.ids.dataset!, version: 2 }),
  },

  // ------------------------------------------------------------ connections
  { operationId: 'listConnectors', as: 'aViewer' },
  {
    operationId: 'createConnection',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({
      connectorId: 'hub-test',
      name: 'Test app',
      credentials: { apiKey: 'test-key-123' },
    }),
    then: (body, w) => {
      w.ids.connection = (body.connection as { id: string }).id;
      expect(JSON.stringify(body)).not.toContain('test-key-123');
    },
  },
  { operationId: 'listConnections', as: 'aViewer', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'getConnection',
    as: 'aViewer',
    path: (w) => ({ connectionId: w.ids.connection! }),
  },
  {
    operationId: 'updateConnection',
    as: 'aOwner',
    path: (w) => ({ connectionId: w.ids.connection! }),
    body: () => ({ name: 'Test app (finance)', grantedToolIds: ['list-records'] }),
  },
  {
    operationId: 'testConnection',
    as: 'aOwner',
    path: (w) => ({ connectionId: w.ids.connection! }),
  },
  {
    operationId: 'disconnectConnection',
    as: 'aOwner',
    path: (w) => ({ connectionId: w.ids.connection! }),
  },
  {
    operationId: 'createConnection',
    label: 'with OAuth',
    cookie: true,
    path: (w) => ({ orgId: w.a.id }),
    body: () => ({ connectorId: OAUTH_DEFINITION.id, name: 'OAuth app' }),
    then: (body, w) => {
      w.ids.oauthState = new URL(body.authorizeUrl as string).searchParams.get('state')!;
    },
  },
  {
    operationId: 'completeOAuth',
    cookie: true,
    query: (w) => ({ state: w.ids.oauthState!, error: 'access_denied' }),
  },

  // ------------------------------------------------------------ authoring (change request 022)
  {
    operationId: 'createCaptureSession',
    as: 'aEditor',
    before: async (w, h) => {
      w.ids.playbook = (
        await createRepository(h.db, w.a.owner, { name: 'Discount approvals', kind: 'knowledge' })
      ).id;
    },
    path: (w) => ({ repositoryId: w.ids.playbook! }),
    then: (body, w) => {
      w.ids.session = body.id as string;
      expect(body.createdBy).toBe(w.a.editor.id);
      expect(
        (body.questions as { key: string; typeIds: string[] }[]).find((q) => q.key === 'decisions')
          ?.typeIds,
      ).toEqual(['hub.decision-rule']);
    },
  },
  {
    operationId: 'answerCaptureQuestion',
    as: 'aEditor',
    path: (w) => ({ sessionId: w.ids.session! }),
    body: () => ({ questionKey: 'decisions', answer: DECISION_ANSWER }),
    then: (body, w) => {
      const [answer] = body.answers as { id: string; question: string; answeredBy: string }[];
      w.ids.answer = answer!.id;
      expect(answer!.answeredBy).toBe(w.a.editor.id);
      expect(answer!.question).toContain('decisions');
    },
  },
  {
    operationId: 'addCaptureMaterial',
    as: 'aEditor',
    path: (w) => ({ sessionId: w.ids.session! }),
    body: (w) => ({ fileId: w.ids.file! }),
    then: (body, w) => {
      expect((body.materials as { id: string }[]).map((m) => m.id)).toEqual([w.ids.file]);
    },
  },
  {
    operationId: 'listCaptureSessions',
    as: 'aViewer',
    path: (w) => ({ repositoryId: w.ids.playbook! }),
    then: (body, w) => {
      expect(body.items).toEqual([
        expect.objectContaining({ id: w.ids.session, answerCount: 1, materialCount: 1 }),
      ]);
    },
  },
  {
    operationId: 'getCaptureSession',
    as: 'aViewer',
    path: (w) => ({ sessionId: w.ids.session! }),
  },
  {
    operationId: 'extractProposals',
    as: 'aEditor',
    // The model is the scripted one, reached through the AI gateway as the server would.
    before: async () => {
      setAiGateway(
        createAiGateway({
          provider: new ScriptedProvider().queue(EXTRACTION_PURPOSE, { output: EXTRACTED }),
        }),
      );
    },
    path: (w) => ({ sessionId: w.ids.session! }),
    then: (body, w) => {
      setAiGateway(undefined);
      const items = body.items as { id: string; cited: boolean; title: string }[];
      expect(items.map((i) => [i.title, i.cited])).toEqual([
        ['Approve large discounts', true],
        ['Small discounts', true],
      ]);
      expect(body.manual).toBe(false);
      expect(body.aiCallId).toEqual(expect.any(String));
      w.ids.proposal = body.id as string;
      w.ids.proposalItem = items[0]!.id;
    },
  },
  {
    operationId: 'listProposals',
    as: 'aViewer',
    path: (w) => ({ sessionId: w.ids.session! }),
    then: (body, w) => {
      expect(body.items).toEqual([
        expect.objectContaining({ id: w.ids.proposal, itemCount: 2, citedCount: 2 }),
      ]);
    },
  },
  {
    operationId: 'getProposal',
    as: 'aViewer',
    path: (w) => ({ sessionId: w.ids.session!, proposalId: w.ids.proposal! }),
    then: (body) => {
      const [item] = body.items as { resolvedSources: { excerpt?: string }[] }[];
      expect(item!.resolvedSources[0]!.excerpt).toBe('the sales director must approve it.');
    },
  },
  {
    operationId: 'decideProposalItem',
    as: 'aEditor',
    path: (w) => ({
      sessionId: w.ids.session!,
      proposalId: w.ids.proposal!,
      itemId: w.ids.proposalItem!,
    }),
    body: () => ({
      decision: 'edited',
      data: {
        name: 'Approve discounts above 10%',
        when: 'A customer asks for a discount above 10%.',
        then: 'The sales director approves it.',
      },
    }),
    then: (body) => {
      const [item] = body.items as { decision: string; editedData?: { name: string } }[];
      expect(item!.decision).toBe('edited');
      expect(item!.editedData?.name).toBe('Approve discounts above 10%');
    },
  },
  {
    operationId: 'acceptCitedItems',
    as: 'aEditor',
    path: (w) => ({ sessionId: w.ids.session!, proposalId: w.ids.proposal! }),
    then: (body) => {
      expect((body.items as { decision: string }[]).map((i) => i.decision)).toEqual([
        'edited',
        'accepted',
      ]);
    },
  },
  {
    operationId: 'createDraftFromProposal',
    as: 'aEditor',
    path: (w) => ({ sessionId: w.ids.session!, proposalId: w.ids.proposal! }),
    then: (body, w) => {
      w.ids.captureDraft = body.id as string;
      expect((body.entries as { title: string }[]).map((e) => e.title).sort()).toEqual([
        'Approve discounts above 10%',
        'Small discounts',
      ]);
    },
  },
  {
    operationId: 'writeProposalItem',
    as: 'aEditor',
    path: (w) => ({ sessionId: w.ids.session! }),
    body: (w) => ({
      typeId: 'hub.decision-rule',
      data: {
        name: 'Discounts for new customers',
        when: 'A new customer asks for a discount.',
        then: 'The account manager decides.',
      },
      answerIds: [w.ids.answer!],
    }),
    then: (body) => {
      expect(body.manual).toBe(true);
      expect(body.aiCallId).toBeUndefined();
      expect((body.items as { decision: string }[]).map((i) => i.decision)).toEqual(['accepted']);
    },
  },

  // ------------------------------------------------------------ library (WP-23 mapping)
  { operationId: 'searchLibrary', as: 'bViewer', query: () => ({ q: 'working capital' }) },
  {
    operationId: 'searchLibrary',
    label: 'highest rated first (change request 046)',
    as: 'bViewer',
    query: () => ({ sort: 'rating' }),
  },
  { operationId: 'listLibraryFilters', as: 'bViewer' },
  { operationId: 'getCreator', as: 'bViewer', path: (w) => ({ orgSlug: w.a.slug }) },

  // ------------------------------------------------------------ notifications (WP-23 mapping)
  {
    operationId: 'watchRepository',
    as: 'bViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'unwatchRepository',
    as: 'bViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'listNotifications',
    as: 'aOwner',
    before: async (w, h) => {
      await notify(h.db, w.a.editor, {
        name: 'ai.limit-near',
        subject: { kind: 'organisation', id: w.a.id },
        payload: { percent: 80 },
      });
    },
    then: (body, w) => {
      w.ids.notification = (body.items as { id: string }[])[0]!.id;
    },
  },
  {
    operationId: 'markNotificationRead',
    as: 'aOwner',
    path: (w) => ({ notificationId: w.ids.notification! }),
  },
  { operationId: 'getNotificationPreferences', as: 'aViewer' },
  {
    operationId: 'updateNotificationPreferences',
    as: 'aViewer',
    body: () => ({
      preferences: [{ event: 'change-request.opened', channel: 'email', enabled: false }],
    }),
  },

  // ------------------------------------------------------------ export and import (WP-23)
  {
    operationId: 'exportRepository',
    as: 'bViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    query: () => ({ at: '1.0' }),
  },
  {
    operationId: 'importRepository',
    as: 'aEditor',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    form: () =>
      textUpload(
        'principle.md',
        '---\ntype: hub.principle\ndata:\n  name: Imported by hand\n  statement: Written in a text editor.\n---\n',
      ),
  },

  // ------------------------------------------------------------ adaptation (WP-25)
  {
    operationId: 'getAdaptation',
    as: 'bViewer',
    // B's fork gains a data requirement and a parameter of its own, and B uploads its sales.
    before: async (w, h) => {
      const repositoryId = w.ids.fork!;
      const draft = await createDraft(h.db, w.b.editor, { repositoryId, title: 'Needs' });
      const put = async (typeId: string, data: Record<string, unknown>) =>
        (
          await putDraftEntry(h.db, w.b.editor, {
            repositoryId,
            draftId: draft.id,
            entry: { typeId, data },
          })
        ).entryId;
      w.ids.requirement = await put('hub.data-requirement', {
        name: 'Monthly revenue',
        description: 'Revenue each month.',
        dataKind: 'number',
        essential: true,
      });
      w.ids.parameter = await put('hub.parameter', {
        name: 'Target margin',
        description: 'The margin to aim for.',
        valueKind: 'number',
        defaultNumber: 30,
      });
      await saveVersion(h.db, w.b.editor, { repositoryId, draftId: draft.id, message: 'Needs' });
      await publishDraft(h.db, w.b.editor, { repositoryId, draftId: draft.id });
      const form = csv();
      form.set('name', 'Monthly revenue');
      const dataset = await h.call('POST', `/organisations/${w.b.id}/datasets`, {
        token: w.tokens.bEditor!,
        form,
      });
      w.ids.bDataset = (dataset.body as { dataset: { id: string } }).dataset.id;
    },
    path: (w) => ({ repositoryId: w.ids.fork! }),
    then: (body, w) => {
      expectAllDeclared('getAdaptation', body);
      expect(body.requirements).toEqual([
        expect.objectContaining({ entryId: w.ids.requirement, essential: true, linked: false }),
      ]);
      expect(body.gaps).toEqual([expect.objectContaining({ entryId: w.ids.requirement })]);
      expect(body.parameters).toEqual([
        expect.objectContaining({ entryId: w.ids.parameter, set: false }),
      ]);
    },
  },
  // ------------------------------------------------------------ opportunity scan (change request 043)
  {
    operationId: 'listSuggestedLinks',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork! }),
    then: (body, w) => {
      expectAllDeclared('listSuggestedLinks', body);
      for (const item of body.items as { requirementId: string; source: { kind: string } }[]) {
        expect(item.requirementId).toBe(w.ids.requirement);
        expect(['brain-entry', 'dataset-column', 'connector-tool']).toContain(item.source.kind);
      }
    },
  },
  {
    operationId: 'scanOpportunities',
    as: 'bViewer',
    path: (w) => ({ orgId: w.b.id }),
    then: (body, w) => {
      expectAllDeclared('scanOpportunities', body);
      const items = body.items as { repository: { id: string }; fork?: { repositoryId: string } }[];
      expect(items.find((i) => i.repository.id === w.ids.repository)).toMatchObject({
        fork: { repositoryId: w.ids.fork },
      });
    },
  },
  {
    operationId: 'getOpportunity',
    as: 'bViewer',
    path: (w) => ({ orgId: w.b.id, repositoryId: w.ids.repository! }),
    then: (body, w) => {
      expectAllDeclared('getOpportunity', body);
      expect(body).toMatchObject({ repository: { id: w.ids.repository } });
      expect(Array.isArray(body.requirements)).toBe(true);
    },
  },
  // ------------------------------------------------------------ ratings and reviews (change request 046)
  {
    operationId: 'saveMyReview',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    body: () => ({ rating: 4, text: 'Works for us once our data was linked.', showNames: true }),
    then: (body, w) => {
      expectAllDeclared('saveMyReview', body);
      expect(body).toMatchObject({ rating: 4, mine: true, writer: { named: true } });
      w.ids.review = body.id as string;
    },
  },
  {
    operationId: 'getReviewSummary',
    as: 'bViewer',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    then: (body, w) => {
      expectAllDeclared('getReviewSummary', body);
      expect(body).toMatchObject({
        reviewable: true,
        mayReview: false,
        whyNot: 'role',
        mine: { id: w.ids.review },
      });
    },
  },
  {
    operationId: 'listPlaybookReviews',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository! }),
    query: () => ({ rating: '4' }),
    then: (body, w) => {
      expectAllDeclared('listPlaybookReviews', body);
      expect(body.items).toEqual([expect.objectContaining({ id: w.ids.review, mine: false })]);
    },
  },
  {
    operationId: 'replyToReview',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository!, reviewId: w.ids.review! }),
    body: () => ({ text: 'Thank you for trying it.' }),
    then: (body) => {
      expectAllDeclared('replyToReview', body);
      expect(body).toMatchObject({ reply: { text: 'Thank you for trying it.' } });
    },
  },
  {
    operationId: 'hideReview',
    as: 'operatorOwner',
    path: (w) => ({ repositoryId: w.ids.repository!, reviewId: w.ids.review! }),
    body: () => ({ reason: 'Checking moderation.' }),
    then: (body) => {
      expectAllDeclared('hideReview', body);
      expect(body).toMatchObject({ hidden: { reason: 'Checking moderation.' } });
    },
  },
  {
    operationId: 'showReview',
    as: 'operatorOwner',
    path: (w) => ({ repositoryId: w.ids.repository!, reviewId: w.ids.review! }),
    then: (body) => {
      expectAllDeclared('showReview', body);
      expect(body.hidden).toBeUndefined();
    },
  },
  {
    operationId: 'deleteReviewReply',
    as: 'aOwner',
    path: (w) => ({ repositoryId: w.ids.repository!, reviewId: w.ids.review! }),
  },
  {
    operationId: 'deleteMyReview',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.repository! }),
  },
  {
    operationId: 'explainOpportunity',
    as: 'bViewer',
    // The scripted model cites the first source it is given: an entry of the playbook.
    before: async () => {
      setAiGateway(
        createAiGateway({
          provider: new ScriptedProvider().queue(OPPORTUNITY_PURPOSE, {
            output: {
              statements: [
                { text: 'It fits the data you have.', citations: ['source-1'] },
                { text: 'Made up.', citations: ['source-999'] },
              ],
            },
          }),
        }),
      );
    },
    path: (w) => ({ orgId: w.b.id, repositoryId: w.ids.repository! }),
    then: (body, w) => {
      setAiGateway(undefined);
      expectAllDeclared('explainOpportunity', body);
      expect(body).toMatchObject({
        repositoryId: w.ids.repository,
        statements: [
          {
            text: 'It fits the data you have.',
            sources: [expect.objectContaining({ kind: 'entry', repositoryId: w.ids.repository })],
          },
        ],
      });
    },
  },
  {
    operationId: 'linkRequirement',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork!, requirementId: w.ids.requirement! }),
    body: (w) => ({
      source: { kind: 'dataset-column', datasetId: w.ids.bDataset, column: 'revenue' },
      note: 'From the monthly sales export.',
    }),
    then: (body) => {
      expect(body).toMatchObject({
        typeId: 'hub.data-link',
        companyPrivate: true,
        basis: 'verified-fact',
      });
    },
  },
  {
    operationId: 'proposeCustomisations',
    as: 'bEditor',
    // The model is the scripted one, reached through the AI gateway as the server would. Its one
    // customisation cites the first source, an entry of the playbook.
    before: async (w) => {
      setAiGateway(
        createAiGateway({
          provider: new ScriptedProvider().queue(ADAPTATION_PURPOSE, {
            output: {
              customisations: [
                {
                  entryId: w.ids.parameter,
                  data: { number: 25 },
                  reason: 'Revenue is linked; a lower margin target suits the first year.',
                  citations: ['source-1'],
                },
              ],
            },
          }),
        }),
      );
    },
    path: (w) => ({ repositoryId: w.ids.fork! }),
    body: () => ({ scope: 'parameters' }),
    then: (body, w) => {
      setAiGateway(undefined);
      w.numbers.proposal = body.number as number;
      w.ids.customisation = (body.customisations as { entryId: string }[])[0]!.entryId;
      // What change request 026 C declared beside the change request.
      expectAllDeclared('proposeCustomisations', body, /^\/(customisations|dropped|aiCallId)/);
      expect(body).toMatchObject({
        status: 'open',
        aiProposed: true,
        targetRepositoryId: w.ids.fork,
      });
      expect(body.customisations).toEqual([
        expect.objectContaining({
          targetEntryId: w.ids.parameter,
          typeId: 'hub.parameter-value',
          basis: 'assumption',
          sources: [expect.objectContaining({ kind: 'entry', repositoryId: w.ids.fork })],
        }),
      ]);
    },
  },
  {
    operationId: 'declineCustomisation',
    as: 'bEditor',
    path: (w) => ({
      repositoryId: w.ids.fork!,
      number: w.numbers.proposal!,
      entryId: w.ids.customisation!,
    }),
    then: (body, w) => {
      expectAllDeclared('declineCustomisation', body);
      expect(body).toMatchObject({
        entryId: w.ids.customisation,
        title: 'Target margin',
        change: 'removed',
      });
    },
  },
  {
    operationId: 'setParameterValue',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork!, parameterId: w.ids.parameter! }),
    body: () => ({ number: 28, rationale: 'Our first-year target.' }),
    then: (body, w) => {
      expect(body).toMatchObject({
        typeId: 'hub.parameter-value',
        companyPrivate: true,
        basis: 'verified-fact',
        data: { parameter: { entryId: w.ids.parameter }, number: 28 },
      });
    },
  },
  {
    operationId: 'clearParameterValue',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork!, parameterId: w.ids.parameter! }),
  },
  {
    operationId: 'unlinkRequirement',
    as: 'bEditor',
    path: (w) => ({ repositoryId: w.ids.fork!, requirementId: w.ids.requirement! }),
  },

  // ------------------------------------------------------------ answers (WP-28)
  {
    operationId: 'askQuestion',
    as: 'bViewer',
    // No model is registered here, so the answer is the matching entries of B's fork, each with
    // a link that opens it at the version read.
    body: (w) => ({
      scope: { kind: 'repository', repositoryId: w.ids.fork! },
      question: 'What is the target margin?',
    }),
    then: (body, w) => {
      expectAllDeclared('askQuestion', body);
      w.ids.answer = body.id as string;
      expect(body).toMatchObject({ insufficient: false, aiUsed: false });
      expect(body.statements).toContainEqual({
        text: 'Target margin',
        sources: [
          {
            kind: 'entry',
            repositoryId: w.ids.fork,
            entryId: w.ids.parameter,
            commitId: expect.any(String),
          },
        ],
        resolvedSources: [
          expect.objectContaining({
            accessible: true,
            href: expect.stringMatching(
              new RegExp(`^/repositories/${w.ids.fork}/entries/${w.ids.parameter}\\?at=`),
            ),
          }),
        ],
      });
    },
  },
  {
    operationId: 'getAnswer',
    as: 'bViewer',
    path: (w) => ({ answerId: w.ids.answer! }),
    then: (body, w) => {
      expectAllDeclared('getAnswer', body);
      expect(body).toMatchObject({ id: w.ids.answer, insufficient: false, aiUsed: false });
    },
  },

  // ------------------------------------------------------------ automations, runs and approvals (WP-31)
  {
    operationId: 'createAutomation',
    as: 'aEditor',
    before: async (w, h) => {
      const repository = await createRepository(h.db, w.a.owner, {
        name: 'Finance automations',
        slug: `finance-automations-${run}`,
      });
      w.ids.automationRepository = repository.id;
    },
    path: (w) => ({ orgId: w.a.id }),
    body: (w) => ({
      repositoryId: w.ids.automationRepository!,
      name: 'Weekly totals',
      description: 'Adds up the week.',
      spec: automationSpec('Weekly totals', '1200 + 300'),
    }),
    then: (body, w) => {
      expect(body).toMatchObject({ state: 'draft', repositoryId: w.ids.automationRepository });
      w.ids.automation = body.id as string;
    },
  },
  { operationId: 'listAutomations', as: 'aViewer', path: (w) => ({ orgId: w.a.id }) },
  {
    operationId: 'getAutomation',
    as: 'aViewer',
    path: (w) => ({ automationId: w.ids.automation! }),
  },
  {
    operationId: 'explainAutomation',
    as: 'aViewer',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect((body.steps as unknown[]).length).toBe(2);
    },
  },
  {
    operationId: 'validateAutomation',
    as: 'aViewer',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect(body).toEqual({ valid: true, issues: [] });
    },
  },
  {
    operationId: 'updateAutomation',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    body: () => ({ name: 'Weekly totals', description: 'Adds up the week.' }),
    then: (body) => {
      expect(body).toMatchObject({ name: 'Weekly totals', description: 'Adds up the week.' });
    },
  },
  {
    operationId: 'updateAutomationSpec',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    body: () => ({
      spec: automationSpec('Weekly totals', '1200 + 400'),
      message: 'Counted the extra invoice',
    }),
    then: (body) => {
      expect(body).toMatchObject({ state: 'draft' });
    },
  },
  {
    operationId: 'testRunAutomation',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    body: () => ({}),
    then: (body, w) => {
      expect(body).toMatchObject({ mode: 'test', status: 'queued' });
      w.ids.testRun = body.id as string;
    },
  },
  {
    operationId: 'listRuns',
    as: 'aViewer',
    path: (w) => ({ automationId: w.ids.automation! }),
    query: () => ({ mode: 'test' }),
  },
  {
    operationId: 'getRun',
    as: 'aViewer',
    // The worker takes the test run to the end.
    before: async (w, h) => {
      expect(await advanceRun(h, w.a.id, w.ids.testRun!)).toBe('succeeded');
    },
    path: (w) => ({ runId: w.ids.testRun! }),
    then: (body) => {
      expect(body).toMatchObject({ mode: 'test', status: 'succeeded' });
    },
  },
  {
    operationId: 'approveAutomation',
    as: 'aApprover',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect(body).toMatchObject({ state: 'approved' });
    },
  },
  {
    operationId: 'activateAutomation',
    as: 'aApprover',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect(body).toMatchObject({ state: 'active' });
    },
  },
  {
    operationId: 'runAutomation',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    body: () => ({}),
    then: (body, w) => {
      expect(body).toMatchObject({ mode: 'live', status: 'queued' });
      w.ids.liveRun = body.id as string;
    },
  },
  {
    operationId: 'cancelRun',
    as: 'aOwner',
    path: (w) => ({ runId: w.ids.liveRun! }),
    then: (body) => {
      expect(body).toMatchObject({ status: 'cancelled' });
    },
  },
  {
    operationId: 'pauseAutomation',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect(body).toMatchObject({ state: 'paused' });
    },
  },
  // ------------------------------------------------------------ automation progress (change request 042)
  {
    operationId: 'listAutomationProgress',
    as: 'aViewer',
    path: (w) => ({ orgId: w.a.id }),
    query: () => ({ days: '7' }),
    then: (body, w) => {
      expectAllDeclared('listAutomationProgress', body);
      const items = body.items as { automationId: string; runs: { total: number } }[];
      expect(items.find((i) => i.automationId === w.ids.automation)).toBeDefined();
    },
  },
  {
    operationId: 'setAutomationGoal',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
    body: () => ({ stepId: 'total', direction: 'higher', target: 2000, dueOn: '2027-06-30' }),
    then: (body) => {
      expectAllDeclared('setAutomationGoal', body);
      expect(body).toMatchObject({
        stepId: 'total',
        label: 'Work out the total',
        direction: 'higher',
        target: 2000,
        dueOn: '2027-06-30',
      });
    },
  },
  {
    operationId: 'getAutomationProgress',
    as: 'aViewer',
    path: (w) => ({ automationId: w.ids.automation! }),
    query: () => ({ days: '30' }),
    then: (body, w) => {
      expectAllDeclared('getAutomationProgress', body);
      expect(body).toMatchObject({
        automationId: w.ids.automation,
        period: { days: 30 },
        goal: { stepId: 'total', target: 2000 },
      });
      expect((body.activity as { runs: { cancelled: number } }).runs.cancelled).toBeGreaterThan(0);
    },
  },
  {
    operationId: 'clearAutomationGoal',
    as: 'aEditor',
    path: (w) => ({ automationId: w.ids.automation! }),
  },
  {
    operationId: 'listPendingApprovals',
    as: 'aApprover',
    // An active automation with an approval step, whose live run waits there.
    before: async (w, h) => {
      const spec = {
        ...automationSpec('Supplier payments', '900 + 100'),
        steps: [
          {
            id: 'check',
            kind: 'approval',
            label: 'Finance approves',
            config: { approvers: { roles: ['approver'] }, message: 'Please check the total.' },
          },
          {
            id: 'tell',
            kind: 'notify',
            label: 'Tell the owners',
            config: { recipients: { roles: ['owner'] }, message: 'Payments approved.' },
          },
        ],
      } as AutomationSpec;
      const created = await createAutomation(h.db, w.a.editor, {
        repositoryId: w.ids.automationRepository!,
        name: 'Supplier payments',
        spec,
      });
      const test = await testRunAutomation(h.db, w.a.editor, { automationId: created.id });
      expect(await advanceRun(h, w.a.id, test.id)).toBe('succeeded');
      await approveAutomation(h.db, w.a.approver, { automationId: created.id });
      await activateAutomation(h.db, w.a.approver, { automationId: created.id });
      const live = await startRun(h.db, w.a.editor, { automationId: created.id, mode: 'live' });
      expect(await advanceRun(h, w.a.id, live.id)).toBe('waiting-for-approval');
      w.ids.approvalRun = live.id;
    },
    path: (w) => ({ orgId: w.a.id }),
    then: (body, w) => {
      const items = body.items as { id: string; stepId: string }[];
      expect(items).toEqual([expect.objectContaining({ stepId: 'check' })]);
      w.ids.approval = items[0]!.id;
    },
  },
  {
    operationId: 'decideApproval',
    as: 'aApprover',
    path: (w) => ({ approvalId: w.ids.approval! }),
    body: () => ({ decision: 'approved', comment: 'Checked against the statements.' }),
    then: (body) => {
      expect(body).toMatchObject({ status: 'approved' });
    },
  },

  // ------------------------------------------------------------ change requests 027 and 028
  {
    operationId: 'pauseOrganisationAutomations',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    then: (body, w) => {
      expect(body).toMatchObject({ paused: true, pausedBy: w.a.owner.id });
    },
  },
  {
    operationId: 'resumeOrganisationAutomations',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    then: (body) => {
      expect(body).toEqual({ paused: false });
    },
  },
  {
    operationId: 'listReports',
    as: 'aViewer',
    // A live run saves a report, as its report step would.
    before: async (w, h) => {
      const saved = await saveReport(h.db, w.a.editor, {
        runId: w.ids.approvalRun!,
        title: 'Supplier payments',
        sections: [{ heading: 'Total', body: 1000 }],
      });
      w.ids.report = saved.id;
    },
    query: (w) => ({ runId: w.ids.approvalRun! }),
    then: (body, w) => {
      expect(body.items).toEqual([
        expect.objectContaining({ id: w.ids.report, title: 'Supplier payments', sectionCount: 1 }),
      ]);
    },
  },
  {
    operationId: 'getReport',
    as: 'aViewer',
    path: (w) => ({ reportId: w.ids.report! }),
    then: (body, w) => {
      expect(body).toMatchObject({
        id: w.ids.report,
        runId: w.ids.approvalRun,
        sections: [{ heading: 'Total', body: 1000, aiGenerated: false }],
      });
    },
  },
  {
    operationId: 'retireAutomation',
    as: 'aOwner',
    path: (w) => ({ automationId: w.ids.automation! }),
    then: (body) => {
      expect(body).toMatchObject({ state: 'retired' });
    },
  },

  // ------------------------------------------------------------ automation generation (WP-33)
  {
    operationId: 'generateAutomation',
    as: 'aEditor',
    // The model is the scripted one, reached through the AI gateway as the server would.
    before: async () => {
      setAiGateway(
        createAiGateway({
          provider: new ScriptedProvider().queue(GENERATION_PURPOSE, {
            output: {
              name: 'Monthly totals',
              spec: automationSpec('Monthly totals', '1200 + 300'),
              assumptions: ['The owners are the ones to tell.'],
            },
          }),
        }),
      );
    },
    path: (w) => ({ orgId: w.a.id }),
    body: (w) => ({
      from: 'description',
      forkRepositoryId: w.ids.automationRepository!,
      description: 'Each month, work out the totals and tell the owners.',
    }),
    then: (body, w) => {
      setAiGateway(undefined);
      expectAllDeclared('generateAutomation', body, /^\/(explanation|assumptions|aiUsed)/);
      expect(body).toMatchObject({
        automation: {
          state: 'draft',
          generated: true,
          repositoryId: w.ids.automationRepository,
        },
        assumptions: ['The owners are the ones to tell.'],
        aiUsed: true,
      });
      expect((body.explanation as string[]).length).toBeGreaterThan(0);
    },
  },
  {
    operationId: 'listAutomationRecommendations',
    as: 'bViewer',
    // B's fork gains a recipe needing its revenue, which is no longer linked.
    before: async (w, h) => {
      const repositoryId = w.ids.fork!;
      const draft = await createDraft(h.db, w.b.editor, { repositoryId, title: 'Recipe' });
      await putDraftEntry(h.db, w.b.editor, {
        repositoryId,
        draftId: draft.id,
        entry: {
          typeId: 'hub.automation-recipe',
          data: {
            name: 'Revenue alert',
            purpose: 'Warn when revenue falls.',
            requires: [{ entryId: w.ids.requirement }],
          },
        },
      });
      await saveVersion(h.db, w.b.editor, { repositoryId, draftId: draft.id, message: 'Recipe' });
      await publishDraft(h.db, w.b.editor, { repositoryId, draftId: draft.id });
    },
    path: (w) => ({ orgId: w.b.id }),
    // Only the recipes of one fork (1.9.0, change request 037).
    query: (w) => ({ forkRepositoryId: w.ids.fork! }),
    then: (body, w) => {
      expectAllDeclared('listAutomationRecommendations', body);
      // The fields 1.9.0 declares (change request 037) are given and documented.
      expect(body.items).toContainEqual({
        title: 'Revenue alert',
        forkRepositoryId: w.ids.fork,
        forkName: expect.any(String),
        recipeEntryId: expect.any(String),
        ready: false,
        missing: ['Monthly revenue'],
        missingRequirementIds: [w.ids.requirement],
        parametersNotSet: [],
        hasTemplate: false,
      });
      expect((body.items as { forkRepositoryId: string }[]).map((i) => i.forkRepositoryId)).toEqual(
        (body.items as unknown[]).map(() => w.ids.fork),
      );
    },
  },

  // ------------------------------------------------------------ portfolio (WP-34)
  {
    operationId: 'getPortfolioAdoption',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    before: async (w, h) => {
      // The company removed earlier joins again; the playbook it forked is shared with the portfolio.
      await inviteGroupMember(h.db, w.a.owner, { groupId: w.ids.group!, orgSlug: w.b.slug });
      await respondToGroupInvitation(h.db, w.b.owner, { groupId: w.ids.group!, accept: true });
      await addShare(h.db, w.a.owner, {
        repositoryId: w.ids.repository!,
        granteeKind: 'group',
        granteeId: w.ids.group!,
      });
    },
    then: (body, w) => {
      const [repository] = body.repositories as {
        members: { orgId: string; forked: boolean }[];
      }[];
      expect(repository!.members).toEqual([
        expect.objectContaining({ orgId: w.b.id, forked: true }),
      ]);
    },
  },
  {
    // C9 1.9.0, change request 034 A: the repositories the portfolio shares, with their release.
    operationId: 'listPortfolioLibrary',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    then: (body, w) => {
      expect(body.items).toEqual([
        expect.objectContaining({
          id: w.ids.repository,
          latestRelease: expect.objectContaining({ id: expect.any(String) }),
        }),
      ]);
    },
  },
  {
    operationId: 'recommendUpdate',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    body: (w) => ({
      repositoryId: w.ids.repository,
      releaseId: w.ids.release10,
      message: 'Take this before the quarter closes.',
    }),
  },
  {
    operationId: 'shareMetric',
    as: 'bOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    before: async (w, h) => {
      const put = await putBrainEntry(h.db, w.b.owner, {
        entry: {
          typeId: 'hub.company.metric',
          data: { name: 'Gross margin', value: { value: 31, unit: 'percent' }, asOf: '2026-10-31' },
        },
        provenance: {
          basis: 'assumption',
          sources: [{ kind: 'person', userId: w.b.owner.id, statedAt: new Date().toISOString() }],
        },
      });
      await saveVersion(h.db, w.b.owner, {
        repositoryId: put.repositoryId,
        draftId: put.draftId,
        message: 'Gross margin',
      });
      await publishDraft(h.db, w.b.owner, { repositoryId: put.repositoryId, draftId: put.draftId });
      w.ids.brainMetric = put.entryId;
    },
    body: (w) => ({ brainEntryId: w.ids.brainMetric, label: 'Gross margin' }),
    then: (body, w) => {
      w.ids.sharedMetric = body.id as string;
    },
  },
  {
    operationId: 'listSharedMetrics',
    as: 'aOwner',
    path: (w) => ({ groupId: w.ids.group! }),
    then: (body, w) => {
      expect(body.items).toEqual([
        expect.objectContaining({ id: w.ids.sharedMetric, orgId: w.b.id, label: 'Gross margin' }),
      ]);
    },
  },
  {
    operationId: 'revokeSharedMetric',
    as: 'bOwner',
    path: (w) => ({ groupId: w.ids.group!, sharedMetricId: w.ids.sharedMetric! }),
  },
  // ------------------------------------------------------------ operator console (WP-35)
  {
    operationId: 'listPublishers',
    as: 'operatorOwner',
    query: () => ({ limit: '200' }),
    then: (body, w) => {
      const items = body.items as { organisation: { id: string }; status: string }[];
      expect(items.find((p) => p.organisation.id === w.a.id)).toMatchObject({ status: 'none' });
    },
  },
  {
    operationId: 'setPublisherStatus',
    as: 'operatorOwner',
    path: (w) => ({ orgId: w.b.id }),
    body: () => ({ status: 'verified', reason: 'Checked by the API test.' }),
    then: (body, w) => {
      expect(body).toMatchObject({ status: 'verified', organisation: { id: w.b.id } });
    },
  },
  {
    operationId: 'publishEntryType',
    as: 'operatorOwner',
    body: () => ({
      id: `acme.api-tier-${run}`,
      version: 1,
      label: 'API tier',
      pluralLabel: 'API tiers',
      description: 'A level of service, for the API tests.',
      category: 'knowledge',
      sharingClass: 'knowledge',
      allowedIn: ['knowledge'],
      titleField: 'name',
      fields: [{ key: 'name', label: 'Name', kind: 'text', required: true }],
    }),
    then: (body) => {
      expect(body).toMatchObject({ id: `acme.api-tier-${run}`, version: 1 });
    },
  },
  {
    operationId: 'setEntryTypeStatus',
    as: 'operatorOwner',
    path: () => ({ typeId: `acme.api-tier-${run}`, version: 1 }),
    body: () => ({ status: 'deprecated' }),
    then: (body) => {
      expect(body).toMatchObject({ status: 'deprecated' });
    },
  },
  {
    operationId: 'addUnit',
    as: 'operatorOwner',
    body: () => ({ code: `API${run}`, dimension: 'count', label: 'API things' }),
  },
  {
    operationId: 'publishConnectorDefinition',
    as: 'operatorOwner',
    body: () => ({
      id: `api-ledger-${run}`,
      version: 1,
      name: 'API ledger',
      category: 'accounting',
      description: 'A ledger app, for the API tests.',
      status: 'not-yet-available',
      tools: [],
    }),
  },
  {
    operationId: 'getUsage',
    as: 'operatorOwner',
    query: () => ({ period: new Date().toISOString().slice(0, 7) }),
  },
  {
    operationId: 'setLimits',
    as: 'operatorOwner',
    path: (w) => ({ orgId: w.b.id }),
    body: () => ({ aiMonthlyLimitUsd: 75, automationRunsPerDay: 500 }),
    then: (body) => {
      expect(body).toEqual({ aiMonthlyLimitUsd: 75, automationRunsPerDay: 500 });
    },
  },
  {
    operationId: 'queryAuditLog',
    as: 'aOwner',
    path: (w) => ({ orgId: w.a.id }),
    query: () => ({ limit: '5', since: '2020-01-01T00:00:00.000Z' }),
    then: (body, w) => {
      const items = body.items as { actor: { orgId: string } }[];
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((e) => e.actor.orgId === w.a.id)).toBe(true);
    },
  },
  {
    operationId: 'queryPlatformAudit',
    as: 'operatorOwner',
    query: () => ({ limit: '5' }),
    then: (body) => {
      expect((body.items as { action: string }[])[0]).toMatchObject({
        action: 'operator.set-limits',
      });
    },
  },
];

/** A manual workflow: one calculation, then a message to the owners. */
function automationSpec(name: string, expression: string): AutomationSpec {
  return {
    specVersion: 1,
    name,
    trigger: { kind: 'manual' },
    inputs: [],
    steps: [
      { id: 'total', kind: 'calculate', label: 'Work out the total', config: { expression } },
      {
        id: 'tell',
        kind: 'notify',
        label: 'Tell the owners',
        config: { recipients: { roles: ['owner'] }, message: 'The totals are ready.' },
      },
    ],
  };
}

/** Takes a run as far as it goes, as the worker does (WP-29 runner, WP-30 steps). */
async function advanceRun(h: ApiHarness, orgId: string, runId: string): Promise<string> {
  const runner = createRunner({
    executors: builtInStepExecutors() as AnyStepExecutor[],
    createServices: (db, actor, record) => createStepServices(db, actor, record),
  });
  return (await runner.advance(h.db, { orgId, runId })).outcome;
}

let h: ApiHarness;
const world = {} as World;

beforeAll(async () => {
  h = await createApiHarness();
  process.env[`${OAUTH_SETTING}_CLIENT_ID`] = 'api-test-client';
  process.env[`${OAUTH_SETTING}_CLIENT_SECRET`] = 'api-test-client-secret';
  const seeder = createDatabase(h.tdb.ownerUrl, { max: 1 });
  try {
    await seedCatalogue(seeder.db, [OAUTH_DEFINITION]);
  } finally {
    await seeder.close();
  }
  world.a = await h.organisation({ name: 'Northwind Finance' });
  world.b = await h.organisation({ name: 'Brightwater Foods' });
  world.operator = await h.organisation({ operator: true, name: 'Hub operators' });
  world.spareMemberUserId = (await h.member(world.a.id, 'editor', 'Spare Person')).id;
  world.tokens = {
    aOwner: await h.token(world.a.owner),
    aApprover: await h.token(world.a.approver),
    aEditor: await h.token(world.a.editor),
    aViewer: await h.token(world.a.viewer),
    bOwner: await h.token(world.b.owner),
    bEditor: await h.token(world.b.editor),
    bViewer: await h.token(world.b.viewer),
    operatorOwner: await h.token(world.operator.owner),
  };
  world.session = (await h.sessionFor(world.a.id, 'owner')).cookie;
  world.ids = {};
  world.numbers = {};
  world.lists = {};
});

afterAll(async () => {
  setAiGateway(undefined);
  delete process.env[`${OAUTH_SETTING}_CLIENT_ID`];
  delete process.env[`${OAUTH_SETTING}_CLIENT_SECRET`];
  await stopJobQueue(h.db);
  await h.close();
});

/** The request path from the operation's template and the scenario's parameters. */
function pathFor(operation: ApiOperation, values: Record<string, string | number>): string {
  return operation.path.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`${operation.operationId} needs ${name}`);
    return encodeURIComponent(String(value));
  });
}

describe('acceptance 1: every mapped operation passes its contract test', () => {
  for (const scenario of SCENARIOS) {
    const operation = operationById(scenario.operationId);
    const name = `${operation.operationId}${scenario.label ? ` (${scenario.label})` : ''}: ${operation.method} ${operation.path} gives ${operation.successStatus} and its documented body`;
    it(name, async () => {
      await scenario.before?.(world, h);
      const query = new URLSearchParams(scenario.query?.(world) ?? {}).toString();
      const path = `${pathFor(operation, scenario.path?.(world) ?? {})}${query ? `?${query}` : ''}`;
      const result = await h.call(operation.method, path, {
        ...(scenario.as ? { token: world.tokens[scenario.as]! } : {}),
        ...(scenario.cookie ? { cookie: world.session } : {}),
        ...(scenario.body ? { body: scenario.body(world) } : {}),
        ...(scenario.form ? { form: scenario.form(world) } : {}),
      });
      expect({ status: result.status, body: result.body }).toMatchObject({
        status: operation.successStatus,
      });
      expect(responseIssues(operation, result.status, result.body)).toEqual([]);
      scenario.then?.((result.body ?? {}) as Record<string, unknown>, world);
    });
  }

  it('every mapped operation has a contract test, and every test is for a mapped operation', () => {
    const tested = new Set(SCENARIOS.map((s) => s.operationId));
    expect(Object.keys(MAPPED_OPERATIONS).filter((id) => !tested.has(id))).toEqual([]);
    expect([...tested].filter((id) => !(id in MAPPED_OPERATIONS))).toEqual([]);
  });

  it('every C9 operation is mapped, and one without a mapping answers NOT_FOUND in the standard error shape', async () => {
    // The last one, queryAuditLog, was mapped for test report defect D-01.
    const unmapped = apiOperations().filter((o) => !(o.operationId in MAPPED_OPERATIONS));
    expect(unmapped.map((o) => o.operationId)).toEqual([]);
    const operation = operationById('queryAuditLog');
    const path = operation.path.replace(/\{[^}]+\}/g, world.a.id);
    const response = await handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        headers: { authorization: `Bearer ${world.tokens.aOwner!}` },
      }),
      { db: h.db as ApiDatabase, handlers: {} },
    );
    expect(response.status).toBe(404);
    const body = (await response.json()) as unknown;
    expect(body).toEqual({
      code: 'NOT_FOUND',
      message: 'This part of the API is not available yet.',
    });
    expect(responseIssues(operation, 404, body)).toEqual([]);
  });
});
