/**
 * Checks a server makes of itself: its settings when it starts, and whether it can serve when a
 * hosting service asks (review after Wave 9, findings 9 and 11).
 */
import { sql } from 'drizzle-orm';
import type { Database } from '@hub/db';
import { appDatabase } from './database.js';
import { signUpsPerHour } from './attempts.js';
import { loadWorkspaceEnvironment } from './environment.js';

/**
 * What is wrong with the settings of a server that is about to start, in plain words; empty when
 * nothing is.
 *
 * An https APP_URL means a web server in front of the Hub ends the encryption, and it adds the
 * visitor's address to X-Forwarded-For. With TRUSTED_PROXY_HOPS left at 0 the Hub ignores that
 * and counts every visitor as one address, so thirty wrong passwords from anyone would slow
 * sign-in for everyone, and thirty bad access tokens would stop the API for a quarter of an hour.
 */
export function startupProblems(
  env: Record<string, string | undefined> = process.env,
  server: 'web' | 'worker' = 'web',
): string[] {
  const problems: string[] = [];
  const appUrl = (env.APP_URL ?? '').trim();
  const hosted = /^https:\/\//i.test(appUrl);
  // Security review S-07: the migration role owns the audit log and could rewrite it. Hosted, its
  // password is used only while migrating, never kept where the running servers read settings.
  if (hosted && (env.DATABASE_MIGRATION_URL ?? '').trim())
    problems.push(
      'DATABASE_MIGRATION_URL is set, but the running web app and worker must not hold the migration role’s password: it owns the audit log and could change it. Keep it only where migrations are run, for a release (docs/operations/hosting.md).',
    );
  if (hosted && server === 'worker' && !(env.DATABASE_AUDIT_URL ?? '').trim())
    problems.push(
      'DATABASE_AUDIT_URL is not set, so the worker cannot copy the audit log each hour. Set it to the hub_auditor role’s connection (docs/operations/hosting.md).',
    );
  const hops = (env.TRUSTED_PROXY_HOPS ?? '').trim();
  if (/^https:\/\//i.test(appUrl) && (hops === '' || Number(hops) === 0))
    problems.push(
      'APP_URL is an https address, but TRUSTED_PROXY_HOPS is 0 or not set. Every visitor would count as one network address, so a few wrong passwords from anyone would slow sign-in for everyone. Set TRUSTED_PROXY_HOPS to the number of web servers in front of the Hub that add the visitor’s address to X-Forwarded-For (1 behind Caddy, nginx or a load balancer). See docs/operations/hosting.md.',
    );
  const verification = (env.EMAIL_VERIFICATION ?? '').trim().toLowerCase();
  if (verification && verification !== 'required' && verification !== 'off')
    problems.push(
      `EMAIL_VERIFICATION is "${env.EMAIL_VERIFICATION}". Set it to required (new accounts confirm their email address before signing in, the default) or off.`,
    );
  try {
    signUpsPerHour(env.SIGN_UPS_PER_HOUR ?? '');
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems;
}

/**
 * Refuses to start a server whose settings are unsafe: throws one error listing every problem.
 * Reads the workspace's .env first, as the rest of core does.
 */
export function checkStartupSettings(server: 'web' | 'worker' = 'web'): void {
  loadWorkspaceEnvironment();
  const problems = startupProblems(process.env, server);
  if (problems.length > 0)
    throw new Error(`The Hub cannot start with these settings.\n- ${problems.join('\n- ')}`);
}

/**
 * Whether this server can serve: the database answers a question within a few seconds. Never
 * throws; false when it cannot be reached.
 */
export async function databaseReady(db?: Database): Promise<boolean> {
  try {
    await Promise.race([
      (db ?? appDatabase()).execute(sql`select 1`),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('The database did not answer.')), 5_000);
        timer.unref?.();
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
