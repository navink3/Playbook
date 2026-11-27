// Checks the audit log against its hourly copies in the file store (security review S-07,
// change request 047). See docs/operations/hosting.md, "Checking the audit log".
//
//   npm run audit:verify
//
// Connects as hub_auditor (DATABASE_AUDIT_URL) and reads the copies from the file store the
// settings name (STORAGE_DRIVER and the rest), from the environment or .env. Reports any audit
// row changed or deleted after it was copied, any row that appeared later among copied ids, and
// any copy missing, changed or out of the chain. Exits with status 1 when it finds a problem.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyAuditLog } from '@hub/core';

// .env from the Hub's folder, without overriding settings already made.
const envFile = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.DATABASE_AUDIT_URL?.trim()) {
  console.error('DATABASE_AUDIT_URL is not set. Set it to the hub_auditor role’s connection.');
  process.exit(1);
}
const check = await verifyAuditLog();
console.log(
  `Checked ${check.rowsChecked} audit rows in ${check.copies} copies (up to row ${check.coveredTo}).`,
);
if (check.problems.length === 0) {
  console.log('Nothing was changed, deleted or added after it was copied.');
  process.exit(0);
}
console.error(`${check.problems.length} problems:`);
for (const problem of check.problems) console.error(`- ${problem.message}`);
process.exit(1);
