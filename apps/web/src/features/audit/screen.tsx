/**
 * Settings, Audit log: who did what in the organisation, and when, newest first. Owners and admins
 * only (audit.view); for anyone else the page is not found, and the navigation and Settings tabs
 * leave it out. Data comes from core queryAuditLog with the request's actor, so row-level security
 * gives only this organisation's rows.
 */
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { PlaybookError } from '@playbook/contracts';
import {
  appDatabase,
  listAgents,
  listMembers,
  queryAuditLog,
  type AuditEvent,
} from '@playbook/core';
import {
  Badge,
  Button,
  ButtonLink,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  Select,
  formatDateTime,
  type BadgeTone,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { SettingsTabs } from '../identity/settings-tabs';
import { mayReadAuditLog } from './access';
import { AUDIT_FILTERS, RESULT_LABELS, actionLabel } from './labels';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const AUDIT_PATH = '/settings/audit';

const RESULT_TONES: Record<AuditEvent['result'], BadgeTone> = {
  allowed: 'positive',
  denied: 'caution',
  failed: 'critical',
};

function param(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return typeof value === 'string' ? value : '';
}

/** The address of this screen with its filters and page. */
function auditHref(filters: { action: string; since: string; cursor?: string }): string {
  const query = new URLSearchParams();
  if (filters.action) query.set('action', filters.action);
  if (filters.since) query.set('since', filters.since);
  if (filters.cursor) query.set('cursor', filters.cursor);
  const text = query.toString();
  return text ? `${AUDIT_PATH}?${text}` : AUDIT_PATH;
}

async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

export async function AuditLogScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(AUDIT_PATH);
  if (!mayReadAuditLog(organisation.role)) notFound();
  const db = appDatabase();
  const action = param(params, 'action');
  const chosenAction = (AUDIT_FILTERS as readonly string[]).includes(action) ? action : '';
  const since = /^\d{4}-\d{2}-\d{2}$/.test(param(params, 'since')) ? param(params, 'since') : '';
  const cursor = param(params, 'cursor');
  let page: Awaited<ReturnType<typeof queryAuditLog>>;
  try {
    page = await queryAuditLog(db, actor, {
      organizationId: actor.orgId,
      ...(chosenAction ? { action: chosenAction } : {}),
      ...(since ? { since: `${since}T00:00:00.000Z` } : {}),
      ...(cursor ? { cursor } : {}),
      limit: 50,
    });
  } catch (error) {
    // A page link that no longer works starts again from the first page.
    if (error instanceof PlaybookError && error.code === 'VALIDATION_FAILED' && cursor)
      page = await orNotFound(
        queryAuditLog(db, actor, {
          organizationId: actor.orgId,
          ...(chosenAction ? { action: chosenAction } : {}),
          ...(since ? { since: `${since}T00:00:00.000Z` } : {}),
          limit: 50,
        }),
      );
    else if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    else throw error;
  }
  const [members, agents] = await Promise.all([
    listMembers(db, actor, { organizationId: actor.orgId }),
    listAgents(db, actor, { organizationId: actor.orgId }),
  ]);
  const people = new Map(members.map((m) => [m.userId, m.name]));
  const agentNames = new Map(agents.map((a) => [a.id, a.name]));
  const personName = (id: string): ReactNode => {
    const name = people.get(id);
    return name ? <span data-user-content>{name}</span> : 'Someone who has left';
  };
  const who = (e: AuditEvent): ReactNode => {
    if (e.actor.kind === 'system') return 'Playbook';
    if (e.actor.kind === 'agent') {
      const name = agentNames.get(e.actor.id);
      return (
        <span>
          {name ? <span data-user-content>{name}</span> : 'An AI agent'} (AI agent)
          {e.actor.onBehalfOf ? <> for {personName(e.actor.onBehalfOf)}</> : null}
        </span>
      );
    }
    return personName(e.actor.id);
  };

  return (
    <>
      <PageHeader
        title="Audit log"
        description={`Who did what in ${organisation.name}, and when, newest first. Every action is recorded, including views and anything that was refused. Only owners and admins can see this.`}
      />
      <SettingsTabs current="audit-log" />
      <div className="space-y-4">
        <form method="get" action={AUDIT_PATH} className="flex flex-wrap items-end gap-3">
          <Field id="audit-action" label="What happened" className="w-72">
            <Select id="audit-action" name="action" defaultValue={chosenAction}>
              <option value="">Everything</option>
              {AUDIT_FILTERS.map((a) => (
                <option key={a} value={a}>
                  {actionLabel(a)}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="audit-since" label="From" className="w-48">
            <Input id="audit-since" name="since" type="date" defaultValue={since} />
          </Field>
          <Button type="submit">Show</Button>
        </form>
        <Panel className="p-0">
          <DataTable<AuditEvent>
            caption={`Audit log of ${organisation.name}`}
            captionHidden
            rows={page.items}
            rowKey={(e) => String(e.id)}
            empty={
              <EmptyState
                title="Nothing recorded for this choice"
                explanation="Choose Everything, or an earlier date, to see more."
              />
            }
            columns={[
              {
                key: 'at',
                header: 'When',
                width: 'w-48',
                cell: (e) => formatDateTime(e.at),
              },
              { key: 'who', header: 'Who', cell: who },
              { key: 'what', header: 'What', cell: (e) => actionLabel(e.action) },
              {
                key: 'result',
                header: 'Result',
                width: 'w-28',
                cell: (e) => <Badge tone={RESULT_TONES[e.result]}>{RESULT_LABELS[e.result]}</Badge>,
              },
            ]}
          />
        </Panel>
        {page.nextCursor || cursor ? (
          <div className="flex gap-2">
            {cursor ? (
              <ButtonLink href={auditHref({ action: chosenAction, since })}>
                Back to the newest
              </ButtonLink>
            ) : null}
            {page.nextCursor ? (
              <ButtonLink
                href={auditHref({ action: chosenAction, since, cursor: page.nextCursor })}
              >
                Show older
              </ButtonLink>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
