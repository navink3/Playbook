/**
 * Settings, AI tools and access (C10 screen `tokens`, /settings/access): the person's access
 * tokens, and the organisation's AI agents. Owners and admins also see everyone's tokens and
 * manage the agents. Everything is read and changed through core/tokens.
 */
import { TERMS } from '@hub/contracts';
import {
  appDatabase,
  listAgents,
  listMembers,
  listTokens,
  type AccessToken,
  type AgentAccount,
} from '@hub/core';
import { Badge, DataTable, EmptyState, PageHeader, Panel, Section, formatDate } from '../../ui';
import { ROLE_LABELS, managesPeople } from '../identity/roles';
import { requireOrganisation } from '../identity/server';
import { SettingsTabs } from '../identity/settings-tabs';
import {
  CreateAgentForm,
  CreateTokenForm,
  DisableAgentForm,
  RevokeTokenForm,
} from './access-forms';
import { SCOPE_LABELS } from './labels';
import { ConnectClaudeCode, mcpAddress } from './connect-claude-code';

/** Where programs reach the API. */
function apiAddress(): string {
  return `${(process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/v1`;
}

function expiry(token: AccessToken): string {
  if (!token.expiresAt) return 'Until revoked';
  return new Date(token.expiresAt).getTime() <= Date.now()
    ? `Expired ${formatDate(token.expiresAt)}`
    : formatDate(token.expiresAt);
}

export async function AccessScreen() {
  const { actor, organisation, person } = await requireOrganisation('/settings/access');
  const db = appDatabase();
  const manages = managesPeople(organisation.role);
  const [tokens, agents, members] = await Promise.all([
    listTokens(db, actor, { organizationId: actor.orgId }),
    listAgents(db, actor, { organizationId: actor.orgId }),
    manages ? listMembers(db, actor, { organizationId: actor.orgId }) : Promise.resolve([]),
  ]);
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const personName = new Map(members.map((m) => [m.userId, m.name]));
  const mine = tokens.filter((t) => t.userId === person.userId);
  const others = tokens.filter((t) => t.userId !== person.userId);
  const enabledAgents = agents.filter((a) => !a.disabledAt);

  const tokenColumns = (showPerson: boolean) => [
    {
      key: 'name',
      header: 'Name',
      cell: (t: AccessToken) => (
        <div>
          <span className="font-medium" data-user-content>
            {t.name}
          </span>
          <div className="font-mono text-sm text-ink-muted">{t.prefix}…</div>
        </div>
      ),
    },
    ...(showPerson
      ? [
          {
            key: 'person',
            header: 'Person',
            cell: (t: AccessToken) => (
              <span data-user-content>{personName.get(t.userId) ?? 'A former member'}</span>
            ),
          },
        ]
      : []),
    {
      key: 'holder',
      header: 'Works as',
      cell: (t: AccessToken) =>
        t.holderKind === 'agent' ? (
          <span>
            <Badge tone="accent">{TERMS.agent.label}</Badge>{' '}
            <span data-user-content>{agentName.get(t.agentId ?? '') ?? ''}</span>
          </span>
        ) : showPerson ? (
          'The person'
        ) : (
          'You'
        ),
    },
    {
      key: 'scopes',
      header: 'May',
      cell: (t: AccessToken) => t.scopes.map((s) => SCOPE_LABELS[s]).join(', '),
    },
    {
      key: 'used',
      header: 'Last used',
      width: 'w-32',
      cell: (t: AccessToken) => (t.lastUsedAt ? formatDate(t.lastUsedAt) : 'Not yet'),
    },
    { key: 'expires', header: 'Lasts until', width: 'w-36', cell: expiry },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: 'w-24',
      align: 'right' as const,
      cell: (t: AccessToken) => <RevokeTokenForm tokenId={t.id} name={t.name} />,
    },
  ];

  return (
    <>
      <PageHeader
        title="AI tools and access"
        description={`Let programs and AI tools such as Claude Code work in ${organisation.name}, with the same permissions and review rules as people.`}
      />
      <SettingsTabs current="tokens" />
      <div className="space-y-8">
        <Section
          title="Create an access token"
          description="A token lets a program act as you, or as an AI agent working for you, in this organisation only. Choose only what it needs."
        >
          <Panel>
            <CreateTokenForm
              agents={enabledAgents.map((a) => ({ id: a.id, name: a.name }))}
              apiAddress={apiAddress()}
            />
          </Panel>
        </Section>

        <Section
          title="Connect Claude Code"
          description="Claude Code and other tools that speak MCP work with the Hub through an access token."
        >
          <Panel>
            <ConnectClaudeCode address={mcpAddress()} />
          </Panel>
        </Section>

        <Section title="Your access tokens">
          <DataTable<AccessToken>
            caption="Your access tokens"
            captionHidden
            rows={mine}
            rowKey={(t) => t.id}
            empty={<EmptyState title="No access tokens yet" />}
            columns={tokenColumns(false)}
          />
        </Section>

        {manages ? (
          <Section
            title="Everyone else's access tokens"
            description="As an owner or admin you can revoke anyone's token, for example when they leave."
          >
            <DataTable<AccessToken>
              caption="Everyone else's access tokens"
              captionHidden
              rows={others}
              rowKey={(t) => t.id}
              empty={<EmptyState title="No one else has an access token" />}
              columns={tokenColumns(true)}
            />
          </Section>
        ) : null}

        <Section title={TERMS.agent.plural} description={TERMS.agent.explanation}>
          <DataTable<AgentAccount>
            caption={TERMS.agent.plural}
            captionHidden
            rows={agents}
            rowKey={(a) => a.id}
            empty={<EmptyState title="No AI agents yet" />}
            columns={[
              {
                key: 'name',
                header: 'Name',
                cell: (a) => (
                  <div>
                    <span className="font-medium" data-user-content>
                      {a.name}
                    </span>
                    {a.description ? (
                      <div className="text-sm text-ink-muted" data-user-content>
                        {a.description}
                      </div>
                    ) : null}
                  </div>
                ),
              },
              {
                key: 'ceiling',
                header: 'Highest role',
                width: 'w-36',
                cell: (a) => ROLE_LABELS[a.roleCeiling],
              },
              {
                key: 'status',
                header: 'Status',
                width: 'w-32',
                cell: (a) =>
                  a.disabledAt ? (
                    <Badge tone="neutral">Turned off</Badge>
                  ) : (
                    <Badge tone="positive">Active</Badge>
                  ),
              },
              {
                key: 'actions',
                header: <span className="sr-only">Actions</span>,
                width: 'w-28',
                align: 'right',
                cell: (a) =>
                  manages && !a.disabledAt ? (
                    <DisableAgentForm agentId={a.id} name={a.name} />
                  ) : null,
              },
            ]}
          />
        </Section>

        {manages ? (
          <Section
            title="Add an AI agent"
            description="People then create tokens for it on this screen, and it works for whoever holds the token."
          >
            <Panel>
              <CreateAgentForm />
            </Panel>
          </Section>
        ) : null}
      </div>
    </>
  );
}
