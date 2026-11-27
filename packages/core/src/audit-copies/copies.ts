/**
 * Hourly copies of the audit log, and the check against them (security review S-07, change
 * request 047). The migration role owns the audit log and could switch off its guards; these
 * copies, kept in the file store (with object lock when hosted on S3), make such a change
 * noticeable.
 *
 * Both connect as hub_auditor (DATABASE_AUDIT_URL), which may only call the hub_audit functions
 * (packages/db/migrations/rls/0008-audit-copies.sql): read audit rows, and record and list
 * copies. It reads every organisation's rows, so it is used here and nowhere else.
 *
 * A copy is a text file at `audit/<date>/<first id>-<last id>`: a header line, then one line per
 * row (the row as PostgreSQL's jsonb text, whose key order is fixed). The header names the
 * previous copy's SHA-256, so the copies form a chain and a missing one shows.
 */
import { createHash } from 'node:crypto';
import pg from 'pg';
import { HubError } from '@hub/contracts';
import { fileStorage, type FileStorage } from '../files/storage.js';

/** The format a copy's header names. */
export const AUDIT_COPY_FORMAT = 'hub-audit-copy/1';
/** Rows younger than this are left for the next copy, so open transactions are not jumped over. */
export const AUDIT_COPY_LAG_MS = 10 * 60_000;
/** The most rows one copy holds; a long backlog is copied over several. */
export const AUDIT_COPY_MAX_ROWS = 50_000;
/** How often the worker copies: every hour. */
export const AUDIT_COPY_INTERVAL_MS = 60 * 60_000;

interface CopyHeader {
  format: typeof AUDIT_COPY_FORMAT;
  firstId: number;
  lastId: number;
  rows: number;
  previousSha256: string | null;
  copiedAt: string;
}

/** One copy made. */
export interface AuditCopy {
  storageKey: string;
  firstId: number;
  lastId: number;
  rows: number;
  sha256: string;
}

export interface AuditCopyOptions {
  /** hub_auditor's connection string. Default DATABASE_AUDIT_URL. */
  auditUrl?: string;
  /** Default the file store in use (STORAGE_DRIVER). */
  storage?: FileStorage;
  now?: Date;
  lagMs?: number;
  maxRows?: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const pad = (id: number): string => String(id).padStart(19, '0');

function auditPool(url: string | undefined): pg.Pool {
  const connectionString = url ?? process.env.DATABASE_AUDIT_URL;
  if (!connectionString)
    throw new Error(
      'DATABASE_AUDIT_URL is not set: the audit log copy connects as hub_auditor (docs/operations/hosting.md).',
    );
  return new pg.Pool({ connectionString, max: 1 });
}

interface CopyRecord {
  storage_key: string;
  first_id: string;
  last_id: string;
  row_count: number;
  sha256: string;
  previous_sha256: string | null;
}

/**
 * Copies the audit rows not yet copied (older than the lag) to the file store, as one copy, and
 * records it. Null when there is nothing to copy or another process is copying now. Call it
 * again for a backlog larger than maxRows.
 */
export async function copyAuditLog(options: AuditCopyOptions = {}): Promise<AuditCopy | null> {
  const storage = options.storage ?? fileStorage();
  const now = options.now ?? new Date();
  const pool = auditPool(options.auditUrl);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const locked = await client.query<{ value: boolean }>(
      'select hub_audit.lock_copying() as value',
    );
    if (!locked.rows[0]?.value) {
      await client.query('rollback');
      return null;
    }
    const copies = await client.query<CopyRecord>('select * from hub_audit.list_copies()');
    const last = copies.rows.at(-1);
    const rows = await client.query<{ id: string; row_text: string }>(
      'select id, row_text from hub_audit.rows_to_copy($1::bigint, $2::timestamptz, $3)',
      [
        last ? last.last_id : '0',
        new Date(now.getTime() - (options.lagMs ?? AUDIT_COPY_LAG_MS)).toISOString(),
        options.maxRows ?? AUDIT_COPY_MAX_ROWS,
      ],
    );
    if (rows.rows.length === 0) {
      await client.query('rollback');
      return null;
    }
    const firstId = Number(rows.rows[0]!.id);
    const lastId = Number(rows.rows.at(-1)!.id);
    const header: CopyHeader = {
      format: AUDIT_COPY_FORMAT,
      firstId,
      lastId,
      rows: rows.rows.length,
      previousSha256: last?.sha256 ?? null,
      copiedAt: now.toISOString(),
    };
    const text = [JSON.stringify(header), ...rows.rows.map((r) => r.row_text)].join('\n') + '\n';
    const digest = sha256(text);
    const storageKey = `audit/${now.toISOString().slice(0, 10)}/${pad(firstId)}-${pad(lastId)}`;
    try {
      await storage.put(storageKey, new TextEncoder().encode(text));
    } catch (error) {
      // A copy of these rows was stored before its record was written (a crash between the two):
      // keep that one if it is the same, record it, and go on.
      if (!(error instanceof HubError && error.code === 'CONFLICT_STALE')) throw error;
      const stored = new TextDecoder().decode(await storage.get(storageKey));
      const storedHeader = JSON.parse(stored.slice(0, stored.indexOf('\n'))) as CopyHeader;
      if (
        storedHeader.firstId !== firstId ||
        storedHeader.lastId !== lastId ||
        storedHeader.previousSha256 !== header.previousSha256
      )
        throw new Error(`An audit copy at ${storageKey} holds other rows; it was not replaced.`, {
          cause: error,
        });
      await client.query('select hub_audit.record_copy($1, $2, $3, $4, $5, $6)', [
        storageKey,
        firstId,
        lastId,
        storedHeader.rows,
        sha256(stored),
        storedHeader.previousSha256,
      ]);
      await client.query('commit');
      return { storageKey, firstId, lastId, rows: storedHeader.rows, sha256: sha256(stored) };
    }
    await client.query('select hub_audit.record_copy($1, $2, $3, $4, $5, $6)', [
      storageKey,
      firstId,
      lastId,
      rows.rows.length,
      digest,
      header.previousSha256,
    ]);
    await client.query('commit');
    return { storageKey, firstId, lastId, rows: rows.rows.length, sha256: digest };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

/** Copies until nothing is left to copy; returns every copy made. */
export async function copyAllAuditRows(options: AuditCopyOptions = {}): Promise<AuditCopy[]> {
  const made: AuditCopy[] = [];
  for (;;) {
    const copy = await copyAuditLog(options);
    if (!copy) return made;
    made.push(copy);
  }
}

/** What the check found wrong, in plain words, with the ids or copy concerned. */
export interface AuditProblem {
  kind:
    | 'row-changed'
    | 'row-deleted'
    | 'row-added-later'
    | 'copy-missing'
    | 'copy-unrecorded'
    | 'copy-altered'
    | 'chain-broken';
  message: string;
  id?: number;
  storageKey?: string;
}

export interface AuditCheck {
  copies: number;
  rowsChecked: number;
  /** The last audit row id the copies cover (0 when there are none). */
  coveredTo: number;
  problems: AuditProblem[];
}

interface ParsedCopy {
  storageKey: string;
  header: CopyHeader;
  sha256: string;
  rows: Map<number, string>;
}

function parseCopy(storageKey: string, text: string): ParsedCopy {
  const lines = text.split('\n').filter((line) => line !== '');
  const header = JSON.parse(lines[0] ?? '{}') as CopyHeader;
  const rows = new Map<number, string>();
  for (const line of lines.slice(1))
    rows.set(Number((JSON.parse(line) as { id: number }).id), line);
  return { storageKey, header, sha256: sha256(text), rows };
}

/**
 * Compares the audit log with every copy in the file store: each copy must be recorded, unchanged
 * and in the chain; each copied row must still be in the database exactly as copied; and no row
 * may have appeared later among the ids the copies cover.
 */
export async function verifyAuditLog(
  options: Pick<AuditCopyOptions, 'auditUrl' | 'storage'> = {},
): Promise<AuditCheck> {
  const storage = options.storage ?? fileStorage();
  const problems: AuditProblem[] = [];
  const pool = auditPool(options.auditUrl);
  try {
    const recorded = new Map(
      (await pool.query<CopyRecord>('select * from hub_audit.list_copies()')).rows.map((r) => [
        r.storage_key,
        r,
      ]),
    );
    const copies: ParsedCopy[] = [];
    for (const key of await storage.list('audit/')) {
      const parsed = parseCopy(key, new TextDecoder().decode(await storage.get(key)));
      if (parsed.header.format !== AUDIT_COPY_FORMAT) continue;
      copies.push(parsed);
      const record = recorded.get(key);
      if (!record)
        problems.push({
          kind: 'copy-unrecorded',
          storageKey: key,
          message: `The copy ${key} is in the file store but not in the database's record of copies: that record was changed.`,
        });
      else if (record.sha256 !== parsed.sha256)
        problems.push({
          kind: 'copy-altered',
          storageKey: key,
          message: `The copy ${key} is not the file that was recorded when it was made.`,
        });
    }
    for (const key of recorded.keys())
      if (!copies.some((c) => c.storageKey === key))
        problems.push({
          kind: 'copy-missing',
          storageKey: key,
          message: `The copy ${key} is recorded but missing from the file store.`,
        });

    copies.sort((a, b) => a.header.firstId - b.header.firstId);
    let previous: ParsedCopy | undefined;
    let rowsChecked = 0;
    for (const copy of copies) {
      if (copy.header.previousSha256 !== (previous?.sha256 ?? null))
        problems.push({
          kind: 'chain-broken',
          storageKey: copy.storageKey,
          message: `The copy ${copy.storageKey} does not follow the one before it: a copy is missing or was changed.`,
        });
      // Rows between this copy and the last, and within it, as the database has them now.
      const from = previous ? previous.header.lastId + 1 : 1;
      const now = await pool.query<{ id: string; row_text: string }>(
        'select id, row_text from hub_audit.rows_between($1::bigint, $2::bigint)',
        [from, copy.header.lastId],
      );
      const inDatabase = new Map(now.rows.map((r) => [Number(r.id), r.row_text]));
      for (const [id, text] of copy.rows) {
        rowsChecked += 1;
        const current = inDatabase.get(id);
        if (current === undefined)
          problems.push({
            kind: 'row-deleted',
            id,
            storageKey: copy.storageKey,
            message: `Audit row ${id} was deleted after it was copied.`,
          });
        else if (current !== text)
          problems.push({
            kind: 'row-changed',
            id,
            storageKey: copy.storageKey,
            message: `Audit row ${id} was changed after it was copied.`,
          });
      }
      for (const id of inDatabase.keys())
        if (!copy.rows.has(id))
          problems.push({
            kind: 'row-added-later',
            id,
            message: `Audit row ${id} is among the rows already copied but in no copy: it was added afterwards.`,
          });
      previous = copy;
    }
    return {
      copies: copies.length,
      rowsChecked,
      coveredTo: previous?.header.lastId ?? 0,
      problems,
    };
  } finally {
    await pool.end();
  }
}
