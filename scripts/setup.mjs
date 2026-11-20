// One-time and repeatable local setup: .env, database and mail containers, migrations, browser for tests.
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

if (!existsSync('.env')) {
  const env = readFileSync('.env.example', 'utf8')
    .replace(/^AUTH_SECRET=$/m, `AUTH_SECRET=${randomBytes(32).toString('base64')}`)
    .replace(
      /^CREDENTIALS_ENCRYPTION_KEY=$/m,
      `CREDENTIALS_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
    );
  writeFileSync('.env', env);
  console.log('Created .env with fresh secrets.');
}

for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
}

run('docker compose up -d --wait');
run(
  'docker compose exec -T postgres psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 -f /hub/roles.sql',
);
run('npm run db:migrate');
run('npm run seed --workspaces --if-present');
run('npx playwright install chromium');
console.log('\nSetup complete. Run `npm run dev` and open http://localhost:3000');
