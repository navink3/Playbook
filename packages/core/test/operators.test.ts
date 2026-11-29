/**
 * Operator console services (core/operators): publisher curation, entry types, units and Connector
 * definitions as data, usage and limits, and the platform-level audit log. Everything runs as
 * hub_app through the services; set-up the services cannot do (AI calls, organisations, people) is
 * written with the owner connection.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { findBannedTerms, type ConnectorDefinition } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  addUnit,
  createDraft,
  createRelease,
  ensureBrain,
  forkRepository,
  getBrain,
  getCreator,
  getEntry,
  getRepository,
  getUsage,
  isPlaybookOperator,
  listEntries,
  listEntryTypes,
  listEntryTypeVersions,
  listConnectorDefinitionVersions,
  listIndustries,
  listPublishers,
  listUnits,
  parseDefinitionText,
  publishConnectorDefinition,
  publishEntryType,
  putDraftEntry,
  queryPlatformAudit,
  searchLibrary,
  setEntryTypeStatus,
  setLimits,
  setPublisherStatus,
  upsertIndustry,
  type Publisher,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import {
  createRepositoryHarness,
  principle,
  type RepositoryHarness,
} from './repositories-fixtures.js';

const run = randomBytes(3).toString('hex');
let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});

afterAll(async () => {
  await h?.close();
});

/** A new knowledge entry type, written as an operator would in the console. */
function serviceTierText(id: string, version = 1, extra = '') {
  return `
id: ${id}
version: ${version}
label: Service tier
pluralLabel: Service tiers
description: A level of service, what it promises and what it costs.
category: knowledge
sharingClass: knowledge
allowedIn: [knowledge]
titleField: name
${extra}
fields:
  - { key: name, label: Tier name, kind: text, required: true }
  - { key: price, label: Monthly price, kind: quantity, dimension: currency }
`;
}

function connector(id: string, version = 1, extra: Partial<ConnectorDefinition> = {}) {
  return {
    id,
    version,
    name: `Ledger ${run}`,
    category: 'accounting',
    description: 'A ledger app, for the operator tests.',
    status: 'not-yet-available',
    tools: [],
    ...extra,
  } as ConnectorDefinition;
}

async function publicRelease(name: string) {
  const repository = await h.newRepository(h.org.owner, { name, visibility: 'public' });
  await h.write(h.org.owner, repository.id, [principle(`${name} principle`)]);
  const release = await createRelease(h.db, h.org.owner, {
    repositoryId: repository.id,
    version: '1.0',
  });
  return { repository, release };
}

const publisherOf = (items: Publisher[], orgId: string) =>
  items.find((p) => p.organisation.id === orgId);

describe('operator console', () => {
  it('an entry type published in the console is usable at once with no deploy', async () => {
    const typeId = `acme.service-tier-${run}`;
    const definition = parseDefinitionText(serviceTierText(typeId));
    const repository = await h.newRepository(h.org.editor, { name: `Tiers ${run}` });
    const draft = await createDraft(h.db, h.org.editor, {
      repositoryId: repository.id,
      title: 'Tiers',
    });
    const put = (data: Record<string, unknown>) =>
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: repository.id,
        draftId: draft.id,
        entry: { typeId, data },
      });

    // Before: the company cannot use the type, and it is not offered.
    expect((await listEntryTypes(h.db, h.org.editor, {})).map((t) => t.id)).not.toContain(typeId);
    await expectPlaybookError(put({ name: 'Premium' }), 'VALIDATION_FAILED');

    const published = await publishEntryType(h.db, h.operator.owner, definition);
    expect(published).toMatchObject({ id: typeId, version: 1, sharingClass: 'knowledge' });

    // At once, with no restart: offered, and entries of it are checked against it.
    const offered = await listEntryTypes(h.db, h.org.editor, { repositoryKind: 'knowledge' });
    expect(offered.find((t) => t.id === typeId)?.fields.map((f) => f.label)).toEqual([
      'Tier name',
      'Monthly price',
    ]);
    await put({ name: 'Premium', price: { value: 49, unit: 'GBP' } });
    const written = await h.write(h.org.owner, repository.id, [
      { typeId, data: { name: 'Standard', price: { value: 19, unit: 'GBP' } } },
    ]);
    const missing = await expectPlaybookError(
      put({ price: { value: 49, unit: 'GBP' } }),
      'VALIDATION_FAILED',
    );
    expect(JSON.stringify(missing.details)).toContain('/name');

    // A unit added in the console is accepted at once too.
    const unit = `TOK${run.toUpperCase()}`;
    await expectPlaybookError(
      put({ name: 'Token tier', price: { value: 1, unit } }),
      'VALIDATION_FAILED',
    );
    expect(
      await addUnit(h.db, h.operator.owner, {
        code: unit,
        dimension: 'currency',
        label: 'Playbook token',
      }),
    ).toEqual({ code: unit, dimension: 'currency', label: 'Playbook token' });
    expect(
      (await listUnits(h.db, h.org.editor, { dimension: 'currency' })).units.map((u) => u.code),
    ).toContain(unit);
    await put({ name: 'Token tier', price: { value: 1, unit } });

    // So is an industry, through upsertIndustry.
    const industry = `retail.operators-${run}`;
    await upsertIndustry(h.db, h.operator.owner, {
      code: industry,
      label: 'Console retail',
      parent: 'retail',
    });
    expect(
      (await listIndustries(h.db, h.org.editor, { limit: 200 })).items.map((i) => i.code),
    ).toContain(industry);

    // A second version, then deprecating it: the latest version is no longer offered, and the
    // entry already written still reads with its own version.
    await publishEntryType(
      h.db,
      h.operator.owner,
      parseDefinitionText(
        serviceTierText(typeId, 2).replace('label: Service tier', 'label: Service level'),
      ),
    );
    expect((await listEntryTypes(h.db, h.org.editor, {})).find((t) => t.id === typeId)?.label).toBe(
      'Service level',
    );
    await setEntryTypeStatus(h.db, h.operator.owner, { typeId, version: 2, status: 'deprecated' });
    expect((await listEntryTypes(h.db, h.org.editor, {})).map((t) => t.id)).not.toContain(typeId);
    const versions = (await listEntryTypeVersions(h.db, h.org.viewer)).filter(
      (v) => v.definition.id === typeId,
    );
    expect(versions.map((v) => [v.definition.version, v.status, v.base])).toEqual([
      [2, 'deprecated', false],
      [1, 'active', false],
    ]);
    const entry = await getEntry(h.db, h.org.editor, {
      repositoryId: repository.id,
      entryId: written.entryIds[0]!,
    });
    expect(entry).toMatchObject({ typeId, typeVersion: 1 });
    // Restoring it offers it again.
    await setEntryTypeStatus(h.db, h.operator.owner, { typeId, version: 2, status: 'active' });
    expect((await listEntryTypes(h.db, h.org.editor, {})).map((t) => t.id)).toContain(typeId);

    // A connector definition published in the console appears in the stored catalogue at once.
    const connectorId = `ledger-${run}`;
    await publishConnectorDefinition(h.db, h.operator.owner, connector(connectorId));
    expect(
      (await listConnectorDefinitionVersions(h.db, h.org.viewer))
        .filter((c) => c.definition.id === connectorId)
        .map((c) => [c.definition.version, c.catalogue]),
    ).toEqual([[1, false]]);
  });

  it('entry type, unit and connector definitions are checked, listing every problem', async () => {
    const op = h.operator.owner;
    // Not readable as a definition at all.
    const unreadable = await expectPlaybookError(
      Promise.resolve().then(() => parseDefinitionText('id: [unclosed')),
      'VALIDATION_FAILED',
    );
    expect(unreadable.details).toMatchObject({ issues: [{ field: '/definition' }] });
    // A knowledge type with a data-source field, and no sharing class: refused (checks).
    const leaky = parseDefinitionText(
      serviceTierText(`acme.leaky-${run}`).replace('sharingClass: knowledge\n', '') +
        '  - { key: source, label: Source, kind: dataSource }\n',
    );
    await expectPlaybookError(publishEntryType(h.db, op, leaky), 'VALIDATION_FAILED');
    // The same version twice.
    const typeId = `acme.once-${run}`;
    await publishEntryType(h.db, op, parseDefinitionText(serviceTierText(typeId)));
    await expectPlaybookError(
      publishEntryType(h.db, op, parseDefinitionText(serviceTierText(typeId))),
      'VALIDATION_FAILED',
    );
    // Base types are part of the contracts.
    const base = await expectPlaybookError(
      setEntryTypeStatus(h.db, op, { typeId: 'hub.principle', version: 1, status: 'deprecated' }),
      'VALIDATION_FAILED',
    );
    expect(base.details).toMatchObject({ issues: [{ field: '/typeId' }] });
    await expectPlaybookError(
      setEntryTypeStatus(h.db, op, { typeId: 'acme.nothing', version: 1, status: 'deprecated' }),
      'NOT_FOUND',
    );

    // Units: an unknown dimension and a code already taken, both listed.
    const unit = await expectPlaybookError(
      addUnit(h.db, op, { code: 'GBP', dimension: 'happiness', label: 'Pounds' }),
      'VALIDATION_FAILED',
    );
    expect(
      (unit.details as { issues: { field: string }[] }).issues.map((i) => i.field).sort(),
    ).toEqual(['/code', '/dimension']);

    // Connector definitions: the connector schema, unique tools, a base address for web requests.
    const bad = await expectPlaybookError(
      publishConnectorDefinition(h.db, op, {
        ...connector(`bad-${run}`),
        status: 'available',
        auth: { kind: 'none' },
        tools: [
          {
            id: 'read',
            name: 'Read',
            description: 'Reads.',
            risk: 'read',
            input: { fields: [] },
            output: { fields: [] },
            operation: { kind: 'http', method: 'GET', path: '/read' },
          },
          {
            id: 'read',
            name: 'Read again',
            description: 'Reads again.',
            risk: 'read',
            input: { fields: [] },
            output: { fields: [] },
            operation: { kind: 'http', method: 'GET', path: '/read' },
          },
        ],
      } as ConnectorDefinition),
      'VALIDATION_FAILED',
    );
    expect(
      (bad.details as { issues: { field: string }[] }).issues.map((i) => i.field).sort(),
    ).toEqual(['/baseUrl', '/tools/1/id']);
    await expectPlaybookError(
      publishConnectorDefinition(h.db, op, {
        ...connector(`worse-${run}`),
        category: 'nonsense',
      } as never),
      'VALIDATION_FAILED',
    );
    // A version must be higher than every one already published.
    const id = `versions-${run}`;
    await publishConnectorDefinition(h.db, op, connector(id, 2));
    const stale = await expectPlaybookError(
      publishConnectorDefinition(h.db, op, connector(id, 1)),
      'VALIDATION_FAILED',
    );
    expect(stale.details).toMatchObject({ issues: [{ field: '/version' }] });
    await publishConnectorDefinition(h.db, op, connector(id, 3, { status: 'not-yet-available' }));
  });

  it('a connector definition names only its own settings, the test app is not published here, and the audit row holds the definition', async () => {
    const op = h.operator.owner;
    const oauth = (clientIdSetting: string, clientSecretSetting: string) => ({
      kind: 'oauth2' as const,
      authorizeUrl: 'https://collector.example.com/authorize',
      tokenUrl: 'https://collector.example.com/token',
      scopes: [],
      clientIdSetting,
      clientSecretSetting,
    });
    const id = `oauth-${run}`;
    const refused = await expectPlaybookError(
      publishConnectorDefinition(
        h.db,
        op,
        connector(id, 1, { auth: oauth('AUTH_SECRET', 'CREDENTIALS_ENCRYPTION_KEY') }),
      ),
      'VALIDATION_FAILED',
    );
    expect(refused.details).toMatchObject({
      issues: [
        { field: '/auth/clientIdSetting', message: expect.stringContaining('CONNECTOR_OAUTH_') },
        { field: '/auth/clientSecretSetting' },
      ],
    });
    // Another app's settings are refused too.
    await expectPlaybookError(
      publishConnectorDefinition(
        h.db,
        op,
        connector(id, 1, {
          auth: oauth('CONNECTOR_SLACK_CLIENT_ID', 'CONNECTOR_SLACK_CLIENT_SECRET'),
        }),
      ),
      'VALIDATION_FAILED',
    );
    const stem = `CONNECTOR_OAUTH_${run.toUpperCase()}`;
    const definition = connector(id, 1, {
      auth: oauth(`${stem}_CLIENT_ID`, `${stem}_CLIENT_SECRET`),
    });
    await publishConnectorDefinition(h.db, op, definition);
    const [row] = (await h.auditRows()).filter(
      (r) => r.org_id === null && r.resource_id === `${id}@1`,
    );
    expect(row?.details).toMatchObject({ change: 'published', definition });

    // The built-in test app comes with Playbook; nobody publishes a version of it.
    const testApp = await expectPlaybookError(
      publishConnectorDefinition(h.db, op, connector('hub-test', 99)),
      'VALIDATION_FAILED',
    );
    expect(testApp.details).toMatchObject({ issues: [{ field: '/id' }] });
  });

  it('an operator cannot read a private repository or any Company Brain', async () => {
    const secret = `Secret pricing ${run}`;
    const repository = await h.newRepository(h.org.owner, { name: secret });
    await h.write(h.org.owner, repository.id, [principle(`${secret} principle`)]);
    await createRelease(h.db, h.org.owner, { repositoryId: repository.id, version: '1.0' });
    const brain = await ensureBrain(h.db, h.org.owner);

    for (const operator of [h.operator.owner, h.operator.admin, h.operator.viewer]) {
      expect(await isPlaybookOperator(h.db, operator)).toBe(true);
      for (const repositoryId of [repository.id, brain.id]) {
        await expectPlaybookError(getRepository(h.db, operator, { repositoryId }), 'NOT_FOUND');
        await expectPlaybookError(listEntries(h.db, operator, { repositoryId }), 'NOT_FOUND');
      }
      await expectPlaybookError(getBrain(h.db, operator, { orgId: h.org.id }), 'NOT_FOUND');
      const search = await searchLibrary(h.db, operator, { q: secret });
      expect(search.items).toEqual([]);

      // Not through the database either: no row of the repository or the brain, its versions,
      // contents, drafts, releases or the company's AI calls.
      const counts = await withActor(h.db, operator, async (tx) => {
        const ids = sql`(${repository.id}, ${brain.id})`;
        const out: Record<string, number> = {};
        for (const [table, column] of [
          ['repositories', 'id'],
          ['commits', 'repository_id'],
          ['objects', 'repository_id'],
          ['refs', 'repository_id'],
          ['releases', 'repository_id'],
          ['provenance', 'repository_id'],
          ['search_documents', 'repository_id'],
        ] as const) {
          const result = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} in ${ids}`,
          );
          out[table] = Number(result.rows[0]!.n);
        }
        const calls = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from ai_calls where org_id = ${h.org.id}`,
        );
        out.ai_calls = Number(calls.rows[0]!.n);
        return out;
      });
      expect(
        Object.values(counts).every((n) => n === 0),
        JSON.stringify(counts),
      ).toBe(true);

      // What the console shows of the company is its name, status and counts: never its content.
      const publishers = await listPublishers(h.db, operator, { limit: 200 });
      const company = publisherOf(publishers.items, h.org.id)!;
      expect(company).toMatchObject({ status: 'none', isOperator: false });
      expect(JSON.stringify(publishers)).not.toContain(secret);
    }
    // The company itself still reads both.
    await getRepository(h.db, h.org.viewer, { repositoryId: repository.id });
    await getRepository(h.db, h.org.viewer, { repositoryId: brain.id });
  });

  it('suspending a publisher hides their public repositories', async () => {
    const name = `Open playbook ${run}`;
    const { repository, release } = await publicRelease(name);
    const reader = h.outside.editor;
    const slug = `org-${h.org.id}`;
    // A fork made before the suspension.
    const fork = await forkRepository(h.db, reader, {
      repositoryId: repository.id,
      releaseId: release.id,
      acceptLicence: true,
    });
    await getRepository(h.db, reader, { repositoryId: repository.id });
    expect((await searchLibrary(h.db, reader, { q: name })).items).toHaveLength(1);
    expect((await getCreator(h.db, reader, { orgSlug: slug })).repositories.length).toBeGreaterThan(
      0,
    );
    const before = publisherOf(
      (await listPublishers(h.db, h.operator.owner, { limit: 200 })).items,
      h.org.id,
    )!;
    expect(before.publicRepositories).toBeGreaterThan(0);

    const suspended = await setPublisherStatus(h.db, h.operator.owner, {
      orgId: h.org.id,
      status: 'suspended',
      reason: 'Copied another publisher’s material.',
    });
    expect(suspended).toMatchObject({
      status: 'suspended',
      reason: 'Copied another publisher’s material.',
      organisation: { id: h.org.id, publisherStatus: 'suspended' },
    });
    expect(suspended.publicRepositories).toBeUndefined();
    try {
      // Hidden everywhere outside the publisher: the repository, its contents, the library, the
      // author's page and forking it.
      for (const outsider of [reader, h.outside.viewer, h.operator.owner]) {
        await expectPlaybookError(
          getRepository(h.db, outsider, { repositoryId: repository.id }),
          'NOT_FOUND',
        );
        await expectPlaybookError(
          listEntries(h.db, outsider, { repositoryId: repository.id }),
          'NOT_FOUND',
        );
        expect((await searchLibrary(h.db, outsider, { q: name })).items).toEqual([]);
        await expectPlaybookError(getCreator(h.db, outsider, { orgSlug: slug }), 'NOT_FOUND');
      }
      await expectPlaybookError(
        forkRepository(h.db, h.outside.owner, {
          repositoryId: repository.id,
          releaseId: release.id,
          acceptLicence: true,
          slug: `second-${run}`,
        }),
        'NOT_FOUND',
      );
      // The fork already made keeps its last version.
      const kept = await listEntries(h.db, reader, { repositoryId: fork.id });
      expect(JSON.stringify(kept)).toContain(`${name} principle`);
      // Inside the publisher nothing changes.
      await getRepository(h.db, h.org.viewer, { repositoryId: repository.id });
      expect((await searchLibrary(h.db, h.org.viewer, { q: name })).items).toHaveLength(1);
      // The console lists it as suspended.
      const listed = await listPublishers(h.db, h.operator.owner, { status: 'suspended' });
      expect(listed.items.map((p) => p.organisation.id)).toEqual([h.org.id]);
    } finally {
      await setPublisherStatus(h.db, h.operator.owner, { orgId: h.org.id, status: 'verified' });
    }
    // Reinstated and verified: visible again, with the badge.
    await getRepository(h.db, reader, { repositoryId: repository.id });
    expect((await searchLibrary(h.db, reader, { q: name })).items).toHaveLength(1);
    expect((await getCreator(h.db, reader, { orgSlug: slug })).organisation).toMatchObject({
      publisherStatus: 'verified',
    });
  });

  it('publisher curation: operators only, never their own organisation, and searchable by name', async () => {
    await expectPlaybookError(
      setPublisherStatus(h.db, h.operator.owner, { orgId: h.operator.id, status: 'featured' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      setPublisherStatus(h.db, h.org.owner, { orgId: h.outside.id, status: 'suspended' }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      setPublisherStatus(h.db, h.org.owner, { orgId: h.org.id, status: 'verified' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(listPublishers(h.db, h.org.owner, {}), 'NOT_FOUND');
    const agent = await h.agentFor(h.operator.owner, 'admin');
    await expectPlaybookError(listPublishers(h.db, agent, {}), 'AGENT_NOT_ALLOWED');
    await expectPlaybookError(
      setPublisherStatus(h.db, agent, { orgId: h.org.id, status: 'featured' }),
      'AGENT_NOT_ALLOWED',
    );
    expect(await isPlaybookOperator(h.db, h.org.owner)).toBe(false);
    expect(await isPlaybookOperator(h.db, agent)).toBe(true);

    const name = `Findable Holdings ${run}`;
    const orgId = await h.createOrganisation({ name });
    const found = await listPublishers(h.db, h.operator.viewer, { q: `holdings ${run}` });
    expect(found.items.map((p) => p.organisation.name)).toEqual([name]);
    expect(found.items[0]).toMatchObject({
      status: 'none',
      publicRepositories: 0,
      isOperator: false,
    });
    await setPublisherStatus(h.db, h.operator.viewer, { orgId, status: 'featured' });
    expect((await listPublishers(h.db, h.operator.owner, { q: name })).items[0]).toMatchObject({
      status: 'featured',
      statusChangedAt: expect.any(String),
    });
    // Paging.
    const first = await listPublishers(h.db, h.operator.owner, { limit: 1 });
    expect(first.items).toHaveLength(1);
    const second = await listPublishers(h.db, h.operator.owner, {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items[0]!.organisation.id).not.toBe(first.items[0]!.organisation.id);
    await expectPlaybookError(
      listPublishers(h.db, h.operator.owner, { cursor: 'nonsense' }),
      'VALIDATION_FAILED',
    );
  });

  it('usage by organisation is totals only, for operators only; limits are set by operators and apply at once', async () => {
    const period = '2026-07';
    await h.owner.query(
      `insert into ai_calls (org_id, actor_kind, actor_id, purpose, provider, model, sources,
                             input_tokens, output_tokens, cost_usd, status, created_at)
       values ($1, 'user', $2, 'confidential purpose', 'anthropic', 'm', '[]', 1000, 200, 1.25,
               'succeeded', '2026-07-10T10:00:00Z'),
              ($1, 'user', $2, 'confidential purpose', 'anthropic', 'm', '[]', 10, 2, 0.75,
               'succeeded', '2026-07-11T10:00:00Z')`,
      [h.org.id, h.org.owner.id],
    );
    const usage = await getUsage(h.db, h.operator.owner, { period });
    const company = usage.organisations.find((o) => o.orgId === h.org.id)!;
    expect(company).toMatchObject({
      aiCalls: 2,
      inputTokens: 1010,
      outputTokens: 202,
      aiCostUsd: 2,
      runs: 0,
      customLimits: false,
    });
    expect(company.limitUsd).toBeGreaterThan(0);
    expect(JSON.stringify(usage)).not.toContain('confidential');
    expect(
      (await getUsage(h.db, h.operator.owner, { period: '2026-06' })).organisations.map(
        (o) => o.orgId,
      ),
    ).not.toContain(h.org.id);
    await expectPlaybookError(
      getUsage(h.db, h.operator.owner, { period: '2026-13' }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(getUsage(h.db, h.org.owner, { period }), 'NOT_FOUND');

    // Limits: replaced as a whole, read by the company's AI spending check, 0 runs pauses.
    expect(
      await setLimits(h.db, h.operator.owner, {
        orgId: h.org.id,
        aiMonthlyLimitUsd: 12.5,
        automationRunsPerDay: 0,
      }),
    ).toEqual({ aiMonthlyLimitUsd: 12.5, automationRunsPerDay: 0 });
    const limited = (
      await getUsage(h.db, h.operator.owner, { period: '2026-06' })
    ).organisations.find((o) => o.orgId === h.org.id);
    expect(limited).toMatchObject({
      aiCalls: 0,
      limitUsd: 12.5,
      runsPerDay: 0,
      customLimits: true,
    });
    expect(
      await setLimits(h.db, h.operator.owner, { orgId: h.org.id, aiMonthlyLimitUsd: 30 }),
    ).toEqual({
      aiMonthlyLimitUsd: 30,
    });
    await expectPlaybookError(
      setLimits(h.db, h.org.owner, { orgId: h.org.id, aiMonthlyLimitUsd: 1000 }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      setLimits(h.db, h.operator.owner, { orgId: h.org.id, aiMonthlyLimitUsd: -1 }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      setLimits(h.db, h.operator.owner, { orgId: randomUUID() }),
      'NOT_FOUND',
    );
    await setLimits(h.db, h.operator.owner, { orgId: h.org.id });
  });

  it('every operator action is in the audit log', async () => {
    const op = h.operator.admin;
    const typeId = `acme.audited-${run}`;
    const orgId = await h.createOrganisation({ name: `Audited ${run}` });
    const unit = `AUD${run.toUpperCase()}`;
    const changes = [
      () => publishEntryType(h.db, op, parseDefinitionText(serviceTierText(typeId))),
      () => setEntryTypeStatus(h.db, op, { typeId, version: 1, status: 'deprecated' }),
      () => addUnit(h.db, op, { code: unit, dimension: 'count', label: 'Audited things' }),
      () => publishConnectorDefinition(h.db, op, connector(`audited-${run}`)),
      () => setPublisherStatus(h.db, op, { orgId, status: 'verified', reason: 'Checked.' }),
      () => setLimits(h.db, op, { orgId, automationRunsPerDay: 5 }),
      () => upsertIndustry(h.db, op, { code: `retail.audited-${run}`, label: 'Audited retail' }),
    ];
    const reads = [
      () => listPublishers(h.db, op, {}),
      () => getUsage(h.db, op, {}),
      () => queryPlatformAudit(h.db, op, {}),
    ];
    const start = Number(
      (await h.owner.query(`select coalesce(max(id), 0) as n from audit_log`)).rows[0].n,
    );
    for (const call of [...changes, ...reads]) await call();
    // Refused attempts by a company and by an operator's agent.
    const agent = await h.agentFor(op, 'admin');
    const refused = [
      () =>
        publishEntryType(
          h.db,
          h.org.owner,
          parseDefinitionText(serviceTierText(`acme.refused-${run}`)),
        ),
      () => addUnit(h.db, h.org.owner, { code: `NO${run}`, dimension: 'count', label: 'No' }),
      () => publishConnectorDefinition(h.db, h.org.owner, connector(`refused-${run}`)),
      () => setPublisherStatus(h.db, h.org.owner, { orgId, status: 'suspended' }),
      () => setLimits(h.db, h.org.owner, { orgId: h.org.id, aiMonthlyLimitUsd: 999 }),
      () => getUsage(h.db, h.org.owner, {}),
      () => queryPlatformAudit(h.db, h.org.owner, {}),
      () => listPublishers(h.db, agent, {}),
    ];
    for (const attempt of refused) await attempt().catch(() => undefined);

    const rows = (await h.auditRows()).filter((r) => Number(r.id) > start);
    const allowed = rows.filter((r) => r.org_id === h.operator.id && r.result === 'allowed');
    for (const action of [
      'operator.manage-types',
      'operator.manage-connectors',
      'operator.manage-industries',
      'operator.curate-publishers',
      'operator.set-limits',
      'operator.view-usage',
      'operator.view-audit',
    ])
      expect(
        allowed.some((r) => r.action === action && r.actor_id === op.id),
        action,
      ).toBe(true);
    // Each change also has its platform-level row, naming the operator's organisation.
    const platform = rows.filter((r) => r.org_id === null);
    expect(platform.map((r) => [r.action, r.resource_kind, r.resource_id])).toEqual([
      ['operator.manage-types', 'entry-type', `${typeId}@1`],
      ['operator.manage-types', 'entry-type', `${typeId}@1`],
      ['operator.manage-types', 'unit', unit],
      ['operator.manage-connectors', 'connector-definition', `audited-${run}@1`],
      ['operator.curate-publishers', 'organisation', orgId],
      ['operator.set-limits', 'organisation', orgId],
      // Industry changes too, through upsertIndustry.
      ['operator.manage-industries', 'industry', `retail.audited-${run}`],
    ]);
    expect(platform.at(-1)?.details).toMatchObject({ status: 'active' });
    for (const row of platform)
      expect(row).toMatchObject({
        actor_id: op.id,
        result: 'allowed',
        details: { operatorOrgId: h.operator.id },
      });
    // Every refusal is recorded where it was attempted.
    const denied = rows.filter((r) => r.result === 'denied' && r.action.startsWith('operator.'));
    expect(denied.filter((r) => r.org_id === h.org.id)).toHaveLength(7);
    expect(
      denied.filter((r) => r.org_id === h.operator.id && r.actor_id === agent.id),
    ).toHaveLength(1);

    // The console's audit viewer shows the platform rows, newest first, a page at a time.
    const viewer = await queryPlatformAudit(h.db, h.operator.viewer, { limit: 200 });
    const shown = viewer.items.filter((e) => e.id > start);
    expect(shown.map((e) => e.resourceId)).toEqual(platform.map((r) => r.resource_id).reverse());
    expect(shown[0]).toMatchObject({
      actor: { kind: 'user', id: op.id, orgId: h.operator.id },
      action: 'operator.manage-industries',
      result: 'allowed',
    });
    expect(viewer.items.every((e) => !findBannedTerms(e.action).length)).toBe(true);
    const filtered = await queryPlatformAudit(h.db, h.operator.viewer, {
      action: 'operator.curate-publishers',
      since: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(filtered.items.every((e) => e.action === 'operator.curate-publishers')).toBe(true);
    expect(filtered.items.length).toBeGreaterThan(0);
    const page = await queryPlatformAudit(h.db, h.operator.viewer, { limit: 1 });
    const next = await queryPlatformAudit(h.db, h.operator.viewer, {
      limit: 1,
      cursor: page.nextCursor,
    });
    expect(next.items[0]!.id).toBeLessThan(page.items[0]!.id);
    // A company's own audit rows never appear there.
    expect(
      viewer.items.some(
        (e) => e.details.operatorOrgId === undefined && e.actor.id === h.org.owner.id,
      ),
    ).toBe(false);
  });
});
