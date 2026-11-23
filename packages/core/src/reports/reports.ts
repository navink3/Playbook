/**
 * What automation runs hand to people (WP-30): reports saved to the organisation with the sources
 * they used, and the in-app messages and emails a run sends.
 *
 * Every write belongs to a live run of the actor's own organisation, and is taken with the right
 * to run automations (automation.run-manual), the right the run's person holds: a test run never
 * saves, tells or sends anything (C5 lifecycle rule 1), so a run in test mode is refused here as
 * well as in the steps. Reports are readable inside the organisation with report.view (C7
 * brain-private, change request 028). A run's message is the C9 event automation.message.
 *
 * A report keeps its sources as pointers (C4): the sources the step gave, plus every source the
 * run's earlier steps recorded (automation_run_steps), so a report always lists what it used.
 * Sources are resolved for the reader when the report is read.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, lt, or } from 'drizzle-orm';
import {
  HubError,
  ORG_ROLES,
  SOURCE_KINDS,
  validationError,
  type Actor,
  type OrgRole,
  type ResolvedSource,
  type SourceRef,
  type StepRunRecord,
  type ValidationIssue,
} from '@hub/contracts';
import { schema, type Database, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import { composeEmail, sendEmail } from '../email/index.js';
import { emailsOf } from '../identity/members.js';
import { notify } from '../notifications/deliver.js';
import { resolveSources } from '../provenance/index.js';
import {
  defineService,
  inputSchema,
  type EmittedEvent,
  type ServiceOptions,
} from '../service/index.js';

// ------------------------------------------------------------ shapes

/** One section of a report: a heading and its content (text, a number, a table, a record). */
export interface ReportSection {
  heading: string;
  body: unknown;
}

/** A report as saved: what it says, the run that made it and the sources it used. */
export interface Report {
  id: string;
  orgId: string;
  /** The run that produced it; null once that run is deleted. */
  runId: string | null;
  title: string;
  sections: ReportSection[];
  /** Every source the report used, as pointers (C4). */
  sources: SourceRef[];
  createdAt: string;
}

/** A report read for a person: sections marked where AI wrote them, sources resolved for them. */
export interface ReportDetails extends Report {
  sections: (ReportSection & { aiGenerated: boolean })[];
  /** `sources` resolved for the reader, in the same order (C4 ResolvedSource). */
  resolvedSources: ResolvedSource[];
  /** The automation whose run produced it, when the run is still there. */
  automationId: string | null;
}

/** A report in a list. */
export interface ReportSummary {
  id: string;
  runId: string | null;
  title: string;
  sectionCount: number;
  sourceCount: number;
  createdAt: string;
}

export interface ReportPage {
  items: ReportSummary[];
  nextCursor?: string;
}

/**
 * The key an AI task puts on its output (WP-30), so whatever carries it, a report section for
 * example, shows that AI wrote it. It cannot clash with a field: field keys start with a letter.
 */
export const AI_GENERATED_KEY = '_aiGenerated';

/** Longest report title or section heading. */
export const MAX_REPORT_TITLE_LENGTH = 200;
/** Most sections in one report. */
export const MAX_REPORT_SECTIONS = 100;
/** Largest report, as JSON: one megabyte. */
export const MAX_REPORT_BYTES = 1_000_000;
/** Most sources a report may list. */
export const MAX_REPORT_SOURCES = 500;
/** Longest in-app message a run sends. */
export const MAX_MESSAGE_LENGTH = 2_000;
/** Most people and addresses one email step may send to. */
export const MAX_EMAIL_RECIPIENTS = 50;
/** Longest email subject and body. */
export const MAX_EMAIL_SUBJECT_LENGTH = 300;
export const MAX_EMAIL_BODY_LENGTH = 20_000;

// ------------------------------------------------------------ helpers

const UUID = { type: 'string', format: 'uuid' } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function iso(value: string | Date): string {
  return new Date(value).toISOString();
}

/** Whether a value carries the AI-generated mark anywhere inside it. */
export function containsAiGenerated(value: unknown, depth = 0): boolean {
  if (depth > 50 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => containsAiGenerated(v, depth + 1));
  if (Object.hasOwn(value, AI_GENERATED_KEY)) return true;
  return Object.values(value).some((v) => containsAiGenerated(v, depth + 1));
}

/** A stable key for a source, so the same source is listed once. */
export function sourceKey(source: SourceRef): string {
  const sorted = (v: unknown): unknown =>
    isRecord(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted(v[k])]),
        )
      : v;
  return JSON.stringify(sorted(source));
}

/** The sources, each once, in the order first seen. */
export function uniqueSources(sources: readonly SourceRef[]): SourceRef[] {
  const seen = new Set<string>();
  const out: SourceRef[] = [];
  for (const source of sources) {
    const key = sourceKey(source);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }
  return out;
}

function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      isRecord(value) &&
      typeof value.createdAt === 'string' &&
      typeof value.id === 'string' &&
      !Number.isNaN(Date.parse(value.createdAt))
    )
      return { createdAt: value.createdAt, id: value.id };
  } catch {
    // Not a cursor this list made.
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This page link is not valid. Go back to the first page.',
    },
  ]);
}

// ------------------------------------------------------------ the run a write belongs to

type RunRow = typeof schema.automationRuns.$inferSelect;

/** A run of the actor's own organisation, as the resource a report, message or email belongs to. */
export interface RunResource extends AccessResource {
  kind: 'automation-run';
  orgId: string;
  row: RunRow;
  automationName: string;
}

/** Loads a run of the actor's own organisation; null (NOT_FOUND) for any other. */
async function loadRun(tx: Transaction, actor: Actor, runId: string): Promise<RunResource | null> {
  const r = schema.automationRuns;
  const a = schema.automations;
  const [found] = await tx
    .select({ run: r, automationName: a.name })
    .from(r)
    .innerJoin(a, eq(a.id, r.automationId))
    .where(and(eq(r.id, runId), eq(r.orgId, actor.orgId)))
    .limit(1);
  if (!found) return null;
  return {
    kind: 'automation-run',
    id: found.run.id,
    orgId: found.run.orgId,
    row: found.run,
    automationName: found.automationName,
  };
}

/** Throws unless the run is live: a test run saves, tells and sends nothing. */
function requireLive(resource: RunResource): void {
  if (resource.row.mode !== 'live')
    throw new HubError('FORBIDDEN', {
      message:
        'This is a test run. In a test run nothing is saved, sent or changed; each step only says what it would do.',
      cause: { reason: 'test-run' },
    });
}

/** Every source recorded on a run's steps so far, each once. */
async function recordedSources(tx: Transaction, run: RunRow): Promise<SourceRef[]> {
  const s = schema.automationRunSteps;
  const rows = await tx
    .select({ record: s.record })
    .from(s)
    .where(and(eq(s.runId, run.id), eq(s.orgId, run.orgId)))
    .orderBy(asc(s.startedAt), asc(s.id));
  return uniqueSources(
    rows.flatMap((row) => ((row.record as StepRunRecord | null)?.sources ?? []) as SourceRef[]),
  );
}

/** Problems with sources a caller gave: each must be a source the actor can open. */
async function sourceIssues(
  tx: Transaction,
  actor: Actor,
  sources: readonly unknown[],
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const shaped: { index: number; source: SourceRef }[] = [];
  sources.forEach((source, index) => {
    if (!isRecord(source) || !SOURCE_KINDS.includes(source.kind as SourceRef['kind']))
      issues.push({
        field: `/sources/${index}`,
        code: 'invalid',
        message: 'This is not a source the Hub knows how to open.',
      });
    else shaped.push({ index, source: source as unknown as SourceRef });
  });
  const resolved = await resolveSources(
    tx,
    actor,
    shaped.map((s) => s.source),
    { ownerOrgId: actor.orgId },
  );
  resolved.forEach((r, i) => {
    if (!r.accessible)
      issues.push({
        field: `/sources/${shaped[i]!.index}`,
        code: 'invalid-reference',
        message:
          'This source cannot be opened in your organisation, so the report cannot list it. Check that it still exists.',
      });
  });
  return issues;
}

/** The people a run tells: members holding the roles, and the people named, all current members. */
async function membersFor(
  tx: Transaction,
  orgId: string,
  recipients: { roles?: OrgRole[]; userIds?: string[] },
  field: string,
): Promise<string[]> {
  const m = schema.member;
  const rows = await tx
    .select({ userId: m.userId, role: m.role })
    .from(m)
    .where(eq(m.organizationId, orgId));
  const members = new Set(rows.map((r) => r.userId));
  const issues: ValidationIssue[] = [];
  (recipients.userIds ?? []).forEach((userId, i) => {
    if (!members.has(userId))
      issues.push({
        field: `${field}/userIds/${i}`,
        code: 'invalid-reference',
        message:
          'This person is not a member of the organisation, so the automation cannot tell them.',
      });
  });
  if (issues.length > 0) throw validationError(issues);
  const roles = new Set(recipients.roles ?? []);
  const out = new Set<string>(recipients.userIds ?? []);
  for (const row of rows) if (roles.has(row.role)) out.add(row.userId);
  return [...out];
}

const RECIPIENTS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    roles: { type: 'array', items: { enum: [...ORG_ROLES] }, maxItems: 5, uniqueItems: true },
    userIds: { type: 'array', items: UUID, maxItems: 200, uniqueItems: true },
  },
} as const;

// ------------------------------------------------------------ save

export interface SaveReportInput {
  /** The live run saving it. */
  runId: string;
  title: string;
  sections: ReportSection[];
  /** Sources the step used; the run's recorded sources are added to them. */
  sources?: SourceRef[];
}

const parseSaveReport = inputSchema<SaveReportInput>({
  type: 'object',
  required: ['runId', 'title', 'sections'],
  additionalProperties: false,
  properties: {
    runId: UUID,
    title: { type: 'string', minLength: 1, maxLength: MAX_REPORT_TITLE_LENGTH },
    sections: {
      type: 'array',
      maxItems: MAX_REPORT_SECTIONS,
      items: {
        type: 'object',
        required: ['heading', 'body'],
        additionalProperties: false,
        properties: {
          heading: { type: 'string', minLength: 1, maxLength: MAX_REPORT_TITLE_LENGTH },
          body: {},
        },
      },
    },
    sources: { type: 'array', maxItems: MAX_REPORT_SOURCES, items: { type: 'object' } },
  },
});

function parseSaveReportInput(raw: unknown): SaveReportInput {
  const input = parseSaveReport(raw);
  const issues: ValidationIssue[] = [];
  if (!input.title.trim())
    issues.push({ field: '/title', code: 'required', message: 'Give the report a title.' });
  input.sections.forEach((section, i) => {
    if (!section.heading.trim())
      issues.push({
        field: `/sections/${i}/heading`,
        code: 'required',
        message: 'Give every section a heading.',
      });
    if (section.body === undefined)
      issues.push({ field: `/sections/${i}/body`, code: 'required', message: 'This is required.' });
  });
  let size = Number.POSITIVE_INFINITY;
  try {
    size = Buffer.byteLength(JSON.stringify(input.sections));
  } catch {
    issues.push({ field: '/sections', code: 'invalid', message: 'A section cannot be saved.' });
  }
  if (size > MAX_REPORT_BYTES)
    issues.push({
      field: '/sections',
      code: 'too-long',
      message: `This report is too large to save. Keep it under ${MAX_REPORT_BYTES / 1_000_000} MB.`,
    });
  if (issues.length > 0) throw validationError(issues);
  return input;
}

/**
 * Saves a report to the organisation for a live run, with the sources the step gave and every
 * source the run's steps recorded. VALIDATION_FAILED when a given source cannot be opened.
 */
export const saveReport = defineService<SaveReportInput, RunResource, Report>({
  action: 'automation.run-manual',
  resourceKind: 'report',
  input: parseSaveReportInput,
  load: (tx, input, actor) => loadRun(tx, actor, input.runId),
  act: async ({ tx, actor, input, resource }) => {
    requireLive(resource);
    const given = input.sources ?? [];
    const issues = await sourceIssues(tx, actor, given);
    if (issues.length > 0) throw validationError(issues);
    const sources = uniqueSources([...given, ...(await recordedSources(tx, resource.row))]).slice(
      0,
      MAX_REPORT_SOURCES,
    );
    const id = randomUUID();
    const [row] = await tx
      .insert(schema.reports)
      .values({
        id,
        orgId: resource.orgId,
        runId: resource.id,
        title: input.title.trim(),
        sections: input.sections.map((s) => ({ heading: s.heading.trim(), body: s.body })),
        sources,
      })
      .returning();
    if (!row) throw new HubError('INTERNAL');
    return toReport(row);
  },
  auditDetails: (report) => ({
    reportId: report.id,
    runId: report.runId,
    sections: report.sections.length,
    sources: report.sources.length,
  }),
});

type ReportRow = typeof schema.reports.$inferSelect;

function toReport(row: ReportRow): Report {
  return {
    id: row.id,
    orgId: row.orgId,
    runId: row.runId ?? null,
    title: row.title,
    sections: row.sections,
    sources: row.sources ?? [],
    createdAt: iso(row.createdAt),
  };
}

// ------------------------------------------------------------ read

interface ReportResource extends AccessResource {
  kind: 'report';
  row: ReportRow;
}

/** The actor's own organisation, as the resource lists are read in; any other is NOT_FOUND. */
interface OrganisationResource extends AccessResource {
  kind: 'organization';
  orgId: string;
}

function ownOrganisation(actor: Actor, orgId?: string): OrganisationResource | null {
  const id = orgId ?? actor.orgId;
  return id === actor.orgId ? { kind: 'organization', id, orgId: id } : null;
}

/** One report with its sections (marked where AI wrote them) and its sources resolved. */
export const getReport = defineService<{ reportId: string }, ReportResource, ReportDetails>({
  action: 'report.view',
  resourceKind: 'report',
  input: {
    type: 'object',
    required: ['reportId'],
    additionalProperties: false,
    properties: { reportId: UUID },
  },
  load: async (tx, input, actor) => {
    const r = schema.reports;
    const [row] = await tx
      .select()
      .from(r)
      .where(and(eq(r.id, input.reportId), eq(r.orgId, actor.orgId)))
      .limit(1);
    return row ? { kind: 'report', id: row.id, orgId: row.orgId, row } : null;
  },
  act: async ({ tx, actor, resource }) => {
    const report = toReport(resource.row);
    let automationId: string | null = null;
    if (report.runId) {
      const r = schema.automationRuns;
      const [run] = await tx
        .select({ automationId: r.automationId })
        .from(r)
        .where(and(eq(r.id, report.runId), eq(r.orgId, report.orgId)))
        .limit(1);
      automationId = run?.automationId ?? null;
    }
    return {
      ...report,
      sections: report.sections.map((s) => ({ ...s, aiGenerated: containsAiGenerated(s.body) })),
      resolvedSources: await resolveSources(tx, actor, report.sources, {
        ownerOrgId: report.orgId,
      }),
      automationId,
    };
  },
});

export interface ListReportsInput {
  /** Defaults to the actor's organisation; any other organisation is NOT_FOUND. */
  orgId?: string;
  /** Only the reports of one run. */
  runId?: string;
  cursor?: string;
  /** 1 to 200; 50 by default. */
  limit?: number;
}

/** The organisation's reports, newest first, a page at a time. */
export const listReports = defineService<ListReportsInput, OrganisationResource, ReportPage>({
  action: 'report.view',
  resourceKind: 'report',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: UUID,
      runId: UUID,
      cursor: { type: 'string', maxLength: 500 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const r = schema.reports;
    const limit = input.limit ?? 50;
    const after = input.cursor ? decodeCursor(input.cursor) : undefined;
    const rows = await tx
      .select()
      .from(r)
      .where(
        and(
          eq(r.orgId, resource.orgId),
          input.runId ? eq(r.runId, input.runId) : undefined,
          after
            ? or(
                lt(r.createdAt, after.createdAt),
                and(eq(r.createdAt, after.createdAt), lt(r.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(r.createdAt), desc(r.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit).map((row) => ({
      id: row.id,
      runId: row.runId ?? null,
      title: row.title,
      sectionCount: row.sections.length,
      sourceCount: (row.sources ?? []).length,
      createdAt: iso(row.createdAt),
    }));
    const last = rows[limit - 1];
    return rows.length > limit && last
      ? {
          items,
          nextCursor: encodeCursor({ createdAt: String(last.createdAt), id: last.id }),
        }
      : { items };
  },
});

/** Every source a run's steps have recorded so far, each once: what a report or AI task may use. */
export const listRunSources = defineService<{ runId: string }, RunResource, SourceRef[]>({
  action: 'run.view',
  resourceKind: 'automation-run',
  input: {
    type: 'object',
    required: ['runId'],
    additionalProperties: false,
    properties: { runId: UUID },
  },
  load: (tx, input, actor) => loadRun(tx, actor, input.runId),
  act: async ({ tx, resource }) => recordedSources(tx, resource.row),
});

// ------------------------------------------------------------ in-app messages

export interface SendRunMessageInput {
  runId: string;
  recipients: { roles?: OrgRole[]; userIds?: string[] };
  message: string;
}

/** The message, checked, and who it goes to; delivered once the check is committed. */
interface PreparedMessage {
  recipients: string[];
  event: EmittedEvent<'automation.message'>;
}

const prepareRunMessage = defineService<SendRunMessageInput, RunResource, PreparedMessage>({
  action: 'automation.run-manual',
  resourceKind: 'automation-run',
  input: {
    type: 'object',
    required: ['runId', 'recipients', 'message'],
    additionalProperties: false,
    properties: {
      runId: UUID,
      recipients: RECIPIENTS,
      message: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE_LENGTH, pattern: '\\S' },
    },
  },
  load: (tx, input, actor) => loadRun(tx, actor, input.runId),
  act: async ({ tx, input, resource }) => {
    requireLive(resource);
    const userIds = await membersFor(tx, resource.orgId, input.recipients, '/recipients');
    if (userIds.length === 0)
      throw validationError([
        {
          field: '/recipients',
          code: 'required',
          message: 'Nobody holds these roles or is named, so there is nobody to tell.',
        },
      ]);
    return {
      recipients: userIds,
      event: {
        name: 'automation.message',
        orgId: resource.orgId,
        subject: { kind: 'automation-run', id: resource.id },
        payload: {
          automationId: resource.row.automationId,
          automationName: resource.automationName,
          runId: resource.id,
          message: input.message.trim().slice(0, MAX_MESSAGE_LENGTH),
        },
      },
    };
  },
  auditDetails: (out, { input }) => ({ runId: input.runId, recipients: out.recipients.length }),
});

/**
 * Sends an in-app message from a live run to members holding the roles and to the people named,
 * as the C9 event automation.message (change request 028): each person's notification settings
 * apply, and it opens the run that sent it. VALIDATION_FAILED when a named person is not a
 * member, or nobody would receive it. Delivery happens once the check is saved; a delivery that
 * fails is audited and does not fail the step.
 */
export async function sendRunMessage(
  db: Database,
  actor: Actor,
  input: SendRunMessageInput,
  options?: ServiceOptions,
): Promise<{ recipients: string[] }> {
  const prepared = await prepareRunMessage(db, actor, input, options);
  await notify(db, actor, prepared.event, { recipients: { userIds: prepared.recipients } });
  return { recipients: prepared.recipients };
}

// ------------------------------------------------------------ email

export interface SendRunEmailInput {
  runId: string;
  /** Members holding these roles are emailed, at the address they sign in with. */
  roles?: OrgRole[];
  /** Members to email, at the address they sign in with. */
  userIds?: string[];
  /** Outside addresses (a consequential step, approved before it). */
  addresses?: string[];
  subject: string;
  body: string;
}

/** A plain email address: something@somewhere.tld, no spaces or angle brackets. */
export const EMAIL_ADDRESS_PATTERN = '^[^\\s@<>"(),;:]+@[^\\s@<>"(),;:]+\\.[^\\s@<>"(),;:]+$';

/**
 * Emails members (holding the roles, or named) and outside addresses from a live run, one email
 * each, so no recipient sees another's address. CONNECTION_FAILED when the mail server refuses any of them.
 */
export const sendRunEmail = defineService<
  SendRunEmailInput,
  RunResource,
  { members: number; addresses: number }
>({
  action: 'automation.run-manual',
  resourceKind: 'automation-run',
  input: {
    type: 'object',
    required: ['runId', 'subject', 'body'],
    additionalProperties: false,
    properties: {
      runId: UUID,
      roles: { type: 'array', items: { enum: [...ORG_ROLES] }, maxItems: 5, uniqueItems: true },
      userIds: { type: 'array', items: UUID, maxItems: MAX_EMAIL_RECIPIENTS, uniqueItems: true },
      addresses: {
        type: 'array',
        maxItems: MAX_EMAIL_RECIPIENTS,
        items: { type: 'string', maxLength: 320, pattern: EMAIL_ADDRESS_PATTERN },
      },
      subject: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_EMAIL_SUBJECT_LENGTH,
        pattern: '\\S',
      },
      body: { type: 'string', minLength: 1, maxLength: MAX_EMAIL_BODY_LENGTH, pattern: '\\S' },
    },
  },
  load: (tx, input, actor) => loadRun(tx, actor, input.runId),
  act: async ({ tx, input, resource }) => {
    requireLive(resource);
    const userIds = await membersFor(
      tx,
      resource.orgId,
      { roles: input.roles ?? [], userIds: input.userIds ?? [] },
      '',
    );
    const emails = await emailsOf(userIds);
    const memberAddresses = userIds.map((id) => emails.get(id)).filter((a): a is string => !!a);
    const outside = [...new Set((input.addresses ?? []).map((a) => a.trim().toLowerCase()))];
    const to = [...new Set([...memberAddresses.map((a) => a.toLowerCase()), ...outside])];
    if (to.length === 0)
      throw validationError([
        { field: '', code: 'required', message: 'There is nobody to send this email to.' },
      ]);
    if (to.length > MAX_EMAIL_RECIPIENTS)
      throw validationError([
        {
          field: '',
          code: 'out-of-range',
          message: `One email step can send to at most ${MAX_EMAIL_RECIPIENTS} people and addresses.`,
        },
      ]);
    const message = composeEmail({
      heading: input.subject.trim(),
      paragraphs: input.body
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean),
      footer: `Sent by the automation "${resource.automationName}" in The Hub.`,
    });
    const failed: number[] = [];
    for (const [i, address] of to.entries()) {
      try {
        await sendEmail({ to: address, subject: input.subject.trim(), ...message });
      } catch {
        failed.push(i);
      }
    }
    if (failed.length > 0)
      throw new HubError('CONNECTION_FAILED', {
        message: `The mail server did not accept ${failed.length} of ${to.length} emails. Try again later.`,
        details: { sent: to.length - failed.length, failed: failed.length },
      });
    return { members: memberAddresses.length, addresses: outside.length };
  },
  auditDetails: (out, { input }) => ({ runId: input.runId, ...out }),
});
