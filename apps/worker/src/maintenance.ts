/**
 * The worker's hourly housekeeping (change request 047): copies the audit log's new rows to the
 * file store (security review S-07), and removes limit counts that have expired (S-09). Runs once
 * when the worker starts, then every hour. A failure is logged and tried again the next hour; it
 * never stops the automation queues.
 */
import type { appDatabase } from '@hub/core';
import { AUDIT_COPY_INTERVAL_MS, copyAllAuditRows, sweepLimits } from '@hub/core';

type Database = ReturnType<typeof appDatabase>;

export interface MaintenanceOptions {
  /** hub_auditor's connection string. Default DATABASE_AUDIT_URL; without one, no copy is made. */
  auditUrl?: string;
  intervalMs?: number;
  log?: (message: string) => void;
}

export interface Maintenance {
  /** One round now: the copy, then the sweep. */
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

export function startMaintenance(db: Database, options: MaintenanceOptions = {}): Maintenance {
  const log = options.log ?? ((message: string) => console.log(message));
  const auditUrl = options.auditUrl ?? process.env.DATABASE_AUDIT_URL?.trim();
  if (!auditUrl)
    log('Hub worker: DATABASE_AUDIT_URL is not set, so the audit log is not copied (S-07).');
  let running: Promise<void> | undefined;

  async function round(): Promise<void> {
    if (auditUrl)
      try {
        const copies = await copyAllAuditRows({ auditUrl });
        if (copies.length > 0) {
          const rows = copies.reduce((n, c) => n + c.rows, 0);
          log(`Hub worker: copied ${rows} audit rows (to id ${copies.at(-1)!.lastId}).`);
        }
      } catch (error) {
        log(`Hub worker: the audit log copy failed, and will be tried again: ${String(error)}`);
      }
    try {
      await sweepLimits(Date.now(), db);
    } catch (error) {
      log(`Hub worker: removing expired limit counts failed: ${String(error)}`);
    }
  }

  const runOnce = (): Promise<void> => (running ??= round().finally(() => (running = undefined)));
  void runOnce();
  const timer = setInterval(() => void runOnce(), options.intervalMs ?? AUDIT_COPY_INTERVAL_MS);
  return {
    runOnce,
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
