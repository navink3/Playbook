/**
 * The connected-app screens, as server components: the organisation's connections and the app
 * catalogue (available, not yet available), connecting an app, and one connection with its
 * status and what automations may do in it. Route files under app/connections only render
 * these. Apps that are not yet available are shown but can never be connected.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plug } from 'lucide-react';
import { TERMS, type Connection, type ConnectorDefinition } from '@hub/contracts';
import { getConnection, listConnections, listConnectors } from '@hub/connectors';
import { appDatabase } from '@hub/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  StatusBadge,
  formatDateTime,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { roleAllows } from '../repository/labels';
import { Confirmation, param } from '../repository/screens';
import { orNotFound, requireUuid } from '../repository/server';
import { connectionDefinition } from './server';
import {
  ConnectForm,
  DisconnectForm,
  PermissionsForm,
  ReconnectForm,
  RenameForm,
  TestForm,
  type KeyField,
} from './forms';
import { CATEGORY_LABELS, RISK_LABELS, catalogueOrder, signInLabel } from './labels';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const HOME = '/connections';

export function connectionHref(connectionId: string, rest = ''): string {
  return `${HOME}/${encodeURIComponent(connectionId)}${rest}`;
}

function keyFieldsOf(definition: ConnectorDefinition | undefined): KeyField[] {
  const auth = definition?.auth;
  return auth?.kind === 'api-key' ? auth.fields : [];
}

/** What an app people sign in to asks about the account first (C6 account, "from person"). */
function accountFieldsOf(definition: ConnectorDefinition | undefined) {
  if (definition?.auth?.kind !== 'oauth2') return [];
  return (definition.account?.fields ?? [])
    .filter((f) => f.from === 'person')
    .map((f) => ({
      key: f.key,
      label: f.label,
      ...(f.description ? { description: f.description } : {}),
    }));
}

const ONLY_MANAGERS = 'Only owners and admins connect apps and choose what automations may do.';

/** One app in the catalogue, with whether it can be connected. */
function AppCard({ app, canManage }: { app: ConnectorDefinition; canManage: boolean }) {
  const available = app.status === 'available';
  return (
    <li className="space-y-2 rounded-lg border border-line bg-surface p-4" data-app={app.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-ink">{app.name}</h3>
        <StatusBadge kind="connector" status={app.status} />
      </div>
      <p className="text-sm text-ink-muted">{CATEGORY_LABELS[app.category]}</p>
      <p className="text-sm text-ink">{app.description}</p>
      {available ? (
        canManage ? (
          <ButtonLink href={`${HOME}?connect=${encodeURIComponent(app.id)}`} size="sm">
            Connect {app.name}
          </ButtonLink>
        ) : null
      ) : (
        <p className="text-sm text-ink-muted">This app cannot be connected yet.</p>
      )}
    </li>
  );
}

/** Connecting one app: its sign-in, or why it cannot be connected. */
function ConnectPanel({ app, canManage }: { app: ConnectorDefinition; canManage: boolean }) {
  return (
    <Section title={`Connect ${app.name}`} description={app.description}>
      <Panel className="max-w-2xl space-y-4">
        {app.status !== 'available' ? (
          <EmptyState
            title={`${app.name} is not yet available`}
            explanation="It is listed so you know it is coming. Nothing can be connected to it until it is available."
            action={<ButtonLink href={HOME}>Back to connected apps</ButtonLink>}
          />
        ) : !canManage ? (
          <EmptyState
            title="You cannot connect apps"
            explanation={ONLY_MANAGERS}
            action={<ButtonLink href={HOME}>Back to connected apps</ButtonLink>}
          />
        ) : (
          <>
            <p className="text-sm text-ink-muted">
              {signInLabel(app)} Its sign-in is stored encrypted and is never shown again.
              Automations may use none of its tools until you allow them.
            </p>
            <ConnectForm
              connectorId={app.id}
              appName={app.name}
              keyFields={keyFieldsOf(app)}
              accountFields={accountFieldsOf(app)}
              signsIn={app.auth?.kind === 'oauth2'}
            />
          </>
        )}
      </Panel>
    </Section>
  );
}

export async function ConnectionsScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(HOME);
  const db = appDatabase();
  const [apps, connections] = await Promise.all([
    listConnectors(db, actor, {}),
    listConnections(db, actor, {}),
  ]);
  const canManage = roleAllows(organisation.role, 'connectionManage');
  const connect = param(params, 'connect');
  const chosen = connect ? apps.find((a) => a.id === connect) : undefined;
  if (connect && !chosen) notFound();
  const ordered = catalogueOrder(apps);
  const available = ordered.filter((a) => a.status === 'available');
  const later = ordered.filter((a) => a.status !== 'available');
  const appName = (connection: Connection) =>
    apps.find((a) => a.id === connection.connectorId)?.name ?? 'An app';

  return (
    <>
      <PageHeader
        title={TERMS.connection.plural}
        {...(chosen ? { breadcrumbs: [{ label: TERMS.connection.plural, href: HOME }] } : {})}
        description={`${TERMS.connection.explanation} Data that comes in from an app is checked like any other company data.`}
      />
      {chosen ? (
        <ConnectPanel app={chosen} canManage={canManage} />
      ) : (
        <div className="space-y-8">
          <Section title={`Connected to ${organisation.name}`}>
            <Panel className="p-0">
              <DataTable<Connection>
                caption={`Apps connected to ${organisation.name}`}
                captionHidden
                rows={connections}
                rowKey={(c) => c.id}
                empty={
                  <EmptyState
                    icon={<Plug />}
                    title="No apps connected yet"
                    explanation={
                      canManage
                        ? 'Connect one from the list below.'
                        : `${ONLY_MANAGERS} None has been connected yet.`
                    }
                  />
                }
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    cell: (c) => (
                      <div>
                        <Link href={connectionHref(c.id)} className="font-medium text-accent">
                          <span data-user-content>{c.name}</span>
                        </Link>
                        <div className="text-sm text-ink-muted">{appName(c)}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Status',
                    width: 'w-40',
                    cell: (c) => <StatusBadge kind="connection" status={c.status} />,
                  },
                  {
                    key: 'permissions',
                    header: 'Automations may use',
                    width: 'w-48',
                    cell: (c) =>
                      c.grantedToolIds.length === 0
                        ? 'Nothing yet'
                        : `${c.grantedToolIds.length} ${c.grantedToolIds.length === 1 ? 'tool' : 'tools'}`,
                  },
                ]}
              />
            </Panel>
          </Section>
          <Section title="Available" description={canManage ? undefined : ONLY_MANAGERS}>
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {available.map((app) => (
                <AppCard key={app.id} app={app} canManage={canManage} />
              ))}
            </ul>
          </Section>
          <Section
            title="Not yet available"
            description="These apps are coming. They are listed so you can plan, but cannot be connected yet."
          >
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {later.map((app) => (
                <AppCard key={app.id} app={app} canManage={canManage} />
              ))}
            </ul>
          </Section>
        </div>
      )}
    </>
  );
}

export async function ConnectionScreen({
  connectionId,
  searchParams,
}: {
  connectionId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(connectionHref(connectionId));
  const db = appDatabase();
  const [connection, apps] = await Promise.all([
    orNotFound(getConnection(db, actor, { connectionId: requireUuid(connectionId) })),
    listConnectors(db, actor, {}),
  ]);
  const app = apps.find((a) => a.id === connection.connectorId);
  const canManage = roleAllows(organisation.role, 'connectionManage');
  // The tools of the version the connection was made with, not the app's latest (change
  // request 020 F).
  const definition = await connectionDefinition(actor, connection);
  const tools = (definition?.tools ?? []).map((tool) => ({
    id: tool.id,
    name: tool.name,
    description: tool.description,
    risk: RISK_LABELS[tool.risk].label,
    riskDescription: RISK_LABELS[tool.risk].description,
    granted: connection.grantedToolIds.includes(tool.id),
  }));
  const appName = app?.name ?? 'This app';

  return (
    <>
      <PageHeader
        title={<span data-user-content>{connection.name}</span>}
        breadcrumbs={[{ label: TERMS.connection.plural, href: HOME }]}
        badges={
          <>
            <Badge>{appName}</Badge>
            <StatusBadge kind="connection" status={connection.status} />
          </>
        }
        {...(app ? { description: app.description } : {})}
      />
      {param(params, 'connected') && connection.status === 'connected' ? (
        <Confirmation>
          {appName} is connected. Choose below what automations may do in it.
        </Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <Section
            title="What automations may do"
            description="Automations may use only the tools allowed here. Nothing is allowed until an owner or admin allows it."
          >
            {tools.length === 0 ? (
              <p className="text-sm text-ink-muted">This app has no tools.</p>
            ) : (
              <PermissionsForm
                connectionId={connection.id}
                tools={tools}
                canManage={canManage && connection.status !== 'disconnected'}
              />
            )}
          </Section>
        </div>
        <aside className="space-y-8" aria-label="About this connection">
          <Section title="Status">
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="font-medium text-ink">Status</dt>
                <dd>
                  <StatusBadge kind="connection" status={connection.status} />
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink">Last checked</dt>
                <dd className="text-ink-muted">
                  {connection.lastTestedAt ? formatDateTime(connection.lastTestedAt) : 'Never'}
                </dd>
              </div>
              {connection.lastError && connection.status === 'error' ? (
                <div>
                  <dt className="font-medium text-ink">Problem</dt>
                  <dd className="text-critical">{connection.lastError.message}</dd>
                </div>
              ) : null}
              <div>
                <dt className="font-medium text-ink">Connected</dt>
                <dd className="text-ink-muted">{formatDateTime(connection.createdAt)}</dd>
              </div>
            </dl>
          </Section>
          {canManage ? (
            <>
              {connection.status === 'connected' || connection.status === 'error' ? (
                <Section title="Check">
                  <TestForm connectionId={connection.id} />
                </Section>
              ) : null}
              {connection.status !== 'connected' && app?.status === 'available' ? (
                <Section title="Connect again">
                  <ReconnectForm
                    connectionId={connection.id}
                    keyFields={keyFieldsOf(app)}
                    accountFields={accountFieldsOf(app)}
                    signsIn={app.auth?.kind === 'oauth2'}
                  />
                </Section>
              ) : null}
              <Section title="Name">
                <RenameForm connectionId={connection.id} name={connection.name} />
              </Section>
              {connection.status !== 'disconnected' ? (
                <Section title="Disconnect">
                  <DisconnectForm connectionId={connection.id} />
                </Section>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-ink-muted">{ONLY_MANAGERS}</p>
          )}
        </aside>
      </div>
    </>
  );
}
