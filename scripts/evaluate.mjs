// The real-model evaluation (PLAN section 9, risks 2 and 3): runs AI-assisted authoring,
// adaptation and automation generation through the core services and the real AI provider, on
// material the owner supplies, and writes a report for the owner to judge.
//
//   node scripts/evaluate.mjs --material <folder> --out <folder> [--keep-database]
//
// The material folder (nothing is generated; every input is the owner's own):
//
//   authoring/                 documents an expert wrote about how they work (.pdf .docx .txt .md)
//   adaptation/playbook.zip    a playbook exported from the Hub (Export on the repository screen)
//   adaptation/company-brain.zip   optional: a company's Company Brain exported from the Hub
//   adaptation/instructions.txt    optional: what the company asks the AI to focus on
//   generation/requests.txt    optional: automations described in plain language, separated by a
//                              line with three dashes (---)
//
// Each part runs when its material is there. Everything happens in a database of its own
// (hub_eval_*), created for the run and dropped afterwards unless --keep-database is given. The
// shared `hub` database is never used. Without ANTHROPIC_API_KEY it stops before doing anything.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fail, HUB_ROOT, loadEnvironment, parseArguments } from './lib/operations.mjs';

const HELP = `Runs the real-model evaluation on the owner's material and writes a report.

  node scripts/evaluate.mjs --material <folder> --out <folder> [--keep-database]

  --material       Folder with authoring/, adaptation/ and generation/ material (see the top of
                   scripts/evaluate.mjs, or docs/operations/hosting.md, "Evaluating the AI").
  --out            Folder the report is written into.
  --keep-database  Keep the evaluation's own database afterwards, to look at it in the app.
  --check-setup    Run every step without the AI (no key is used and nothing is charged), to
                   check the material loads. Each AI step reports "AI is not connected".`;

const options = parseArguments(process.argv.slice(2), {
  material: 'value',
  out: 'value',
  'keep-database': 'flag',
  'check-setup': 'flag',
  help: 'flag',
});
if (options.help) {
  console.log(HELP);
  process.exit(0);
}
loadEnvironment();

// --check-setup runs every step without the AI (the key is removed for the run), to check that
// the material loads and the services are reached before any money is spent.
const checkSetup = options['check-setup'] === true;
if (!checkSetup && !process.env.ANTHROPIC_API_KEY?.trim())
  fail(`The evaluation needs the real AI model, and no AI key is set.

Add ANTHROPIC_API_KEY to .env (see docs/operations/hosting.md, "Adding the AI key"), then run
this again. Nothing was done.`);

if (!options.material) fail(`Say where the material is with --material <folder>.\n\n${HELP}`);
if (!options.out) fail(`Say where the report goes with --out <folder>.\n\n${HELP}`);
const material = resolve(options.material);
if (!existsSync(material) || !statSync(material).isDirectory())
  fail(`${material} is not a folder.`);

const has = (path) => existsSync(join(material, path));
const authoring =
  has('authoring') &&
  readdirSync(join(material, 'authoring')).some((f) => /\.(pdf|docx|txt|md|markdown)$/i.test(f));
const adaptation = has('adaptation/playbook.zip');
const generation = has('generation/requests.txt') || adaptation;
if (!authoring && !adaptation && !generation)
  fail(`${material} holds no material the evaluation can use.

Put an expert's documents in authoring/, a playbook exported from the Hub in
adaptation/playbook.zip, or automation requests in generation/requests.txt.`);

console.log(`Evaluating with the real AI model:
  authoring   ${authoring ? 'yes' : 'no material'}
  adaptation  ${adaptation ? 'yes' : 'no playbook.zip'}
  generation  ${generation ? 'yes' : 'no requests and no playbook'}
${checkSetup ? 'Checking the set-up only: the AI is not used.' : "AI use is charged to the key's account."}`);

const run = spawnSync(
  'npx',
  [
    'tsx',
    join(HUB_ROOT, 'scripts', 'evaluation', 'run.ts'),
    '--material',
    material,
    '--out',
    resolve(options.out),
    ...(options['keep-database'] ? ['--keep-database'] : []),
    ...(checkSetup ? ['--check-setup'] : []),
  ],
  {
    cwd: HUB_ROOT,
    stdio: 'inherit',
    env: checkSetup ? { ...process.env, ANTHROPIC_API_KEY: '' } : process.env,
  },
);
process.exit(run.status ?? 1);
