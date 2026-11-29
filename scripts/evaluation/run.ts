/**
 * The real-model evaluation itself, started by scripts/evaluate.mjs once it has checked the key
 * and the material. Everything goes through the core services, as the screens do, with the real
 * AI gateway, in a database made for this run (hub_eval_*). The report says what the AI proposed
 * from the owner's material, what it cited, what it cost, and what a person should check.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';
import type { Actor } from '@playbook/contracts';
import { createAiGateway, isAiConnected, listAiCalls, type AiCall } from '@playbook/ai';
import { seedCatalogue } from '@playbook/connectors';
import {
  addCaptureMaterial,
  closeIdentity,
  configureFileStorage,
  configureIdentity,
  createCaptureSession,
  createLocalFileStorage,
  createOrganization,
  createRelease,
  createRepository,
  ensureBrain,
  extractProposals,
  forkRepository,
  generateAutomation,
  importRepository,
  listAutomationRecommendations,
  proposeCustomisations,
  publishDraft,
  saveVersion,
  setAiGateway,
  setVisibility,
  signUp,
  stopJobQueue,
  suggestSlug,
  uploadFile,
} from '@playbook/core';
import { createDatabase, migrate, withActor } from '@playbook/db';
import { seedPlatformData } from '@playbook/ontology';

const HUB_ROOT = resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const material = option('material')!;
const out = option('out')!;
const keepDatabase = args.includes('--keep-database');
// --check-setup: run every step with no AI key, to check the material loads and the services are
// reached. Each AI step then answers "AI is not connected", and the report says so.
const checkSetup = args.includes('--check-setup');

if (!checkSetup && !isAiConnected()) {
  console.error('ANTHROPIC_API_KEY is not set. Run this through scripts/evaluate.mjs.');
  process.exit(1);
}

// ------------------------------------------------------------ report

interface Stage {
  name: string;
  started: string;
  seconds: number;
  outcome: 'done' | 'refused' | 'failed' | 'skipped';
  notes: string[];
  details: unknown;
}
const stages: Stage[] = [];

async function stage(name: string, work: (notes: string[]) => Promise<unknown>): Promise<unknown> {
  const started = new Date();
  const notes: string[] = [];
  console.log(`\n${name}...`);
  try {
    const details = await work(notes);
    stages.push({
      name,
      started: started.toISOString(),
      seconds: since(started),
      outcome: 'done',
      notes,
      details,
    });
    console.log(`  done in ${since(started)} s`);
    return details;
  } catch (error) {
    const e = error as { code?: string; message?: string; details?: unknown };
    const refused = typeof e.code === 'string' && e.code !== 'INTERNAL';
    notes.push(`${e.code ?? 'ERROR'}: ${e.message ?? String(error)}`);
    stages.push({
      name,
      started: started.toISOString(),
      seconds: since(started),
      outcome: refused ? 'refused' : 'failed',
      notes,
      details: e.details ?? null,
    });
    console.log(`  ${refused ? 'refused' : 'failed'}: ${e.code ?? ''} ${e.message ?? ''}`);
    return undefined;
  }
}

function since(start: Date): number {
  return Math.round((Date.now() - start.getTime()) / 100) / 10;
}

function skipped(name: string, why: string): void {
  stages.push({
    name,
    started: new Date().toISOString(),
    seconds: 0,
    outcome: 'skipped',
    notes: [why],
    details: null,
  });
}

const fileName = (path: string) => path.split('/').pop()!;
const read = (path: string) => new Uint8Array(readFileSync(path));
const documents = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((f) => /\.(pdf|docx|txt|md|markdown)$/i.test(f))
        .sort()
        .map((f) => join(folder, f))
    : [];

// ------------------------------------------------------------ a database of its own

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const databaseName = `hub_eval_${stamp}_${randomBytes(3).toString('hex')}`;
const ownerBase =
  process.env.DATABASE_MIGRATION_URL ?? 'postgres://hub_owner:hub_owner@localhost:5432/hub';
const inDatabase = (url: string, user?: { name: string; password: string }) => {
  const u = new URL(url);
  u.pathname = `/${databaseName}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
};
const ownerUrl = inDatabase(ownerBase);
const appUrl = inDatabase(
  process.env.DATABASE_URL ?? ownerBase,
  process.env.DATABASE_URL ? undefined : { name: 'hub_app', password: 'hub_app' },
);
const authUrl = inDatabase(
  process.env.DATABASE_AUTH_URL ?? ownerBase,
  process.env.DATABASE_AUTH_URL ? undefined : { name: 'hub_auth', password: 'hub_auth' },
);
const filesFolder = join(HUB_ROOT, 'storage', databaseName);

async function admin<T>(work: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerBase });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

console.log(`Preparing the evaluation's own database, ${databaseName}`);
await admin((c) => c.query(`CREATE DATABASE ${databaseName}`));
await migrate(ownerUrl);
const seeder = createDatabase(ownerUrl, { max: 1 });
try {
  await seedPlatformData(seeder.db);
  await seedCatalogue(seeder.db);
} finally {
  await seeder.close();
}
const app = createDatabase(appUrl, { max: 4 });
const db = app.db;
mkdirSync(filesFolder, { recursive: true });
configureFileStorage(createLocalFileStorage(filesFolder));
configureIdentity({
  authUrl,
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
  secret: randomBytes(32).toString('base64'),
});
setAiGateway(createAiGateway());

async function organisation(label: string): Promise<Actor> {
  const email = `evaluation-${label}-${randomBytes(4).toString('hex')}@example.invalid`;
  const { userId } = await signUp({
    name: `Evaluation ${label}`,
    email,
    password: randomBytes(18).toString('base64url'),
  });
  // Identity is configured here without email verification, so the account is made at once.
  if (!userId) throw new Error('The evaluation needs EMAIL_VERIFICATION off for its own accounts.');
  const name = `Evaluation ${label} ${randomBytes(2).toString('hex')}`;
  const org = await createOrganization(
    db,
    { kind: 'user', id: userId },
    { name, slug: suggestSlug(name) },
  );
  const actor: Actor = { kind: 'user', id: userId, orgId: org.id };
  actorsUsed.push(actor);
  return actor;
}
const actorsUsed: Actor[] = [];

let exitCode = 0;
try {
  // ---------------------------------------------------------- 1. authoring
  const authoringFiles = documents(join(material, 'authoring'));
  if (authoringFiles.length === 0) skipped('Authoring', 'No documents in authoring/.');
  else {
    const expert = await organisation('expert');
    await stage(
      'Authoring: organising an expert’s documents into proposed entries',
      async (notes) => {
        const repository = await createRepository(db, expert, {
          name: 'Evaluation playbook (authoring)',
        });
        const session = await createCaptureSession(db, expert, { repositoryId: repository.id });
        for (const path of authoringFiles) {
          const file = await uploadFile(db, expert, {
            fileName: fileName(path),
            bytes: read(path),
          });
          await addCaptureMaterial(db, expert, { sessionId: session.id, fileId: file.id });
          notes.push(`Material: ${fileName(path)}`);
        }
        const proposal = await extractProposals(db, expert, { sessionId: session.id });
        return {
          aiCallId: proposal.aiCallId,
          items: proposal.items.map((item) => ({
            type: item.typeId,
            title: item.title,
            cited: item.cited,
            sources: item.resolvedSources.map((s) => ({
              label: s.label,
              excerpt: s.excerpt ?? null,
            })),
            data: item.data,
          })),
        };
      },
    );
  }

  // ---------------------------------------------------------- 2. adaptation
  const playbookZip = join(material, 'adaptation', 'playbook.zip');
  let forkId: string | undefined;
  let company: Actor | undefined;
  if (!existsSync(playbookZip)) skipped('Adaptation', 'No adaptation/playbook.zip.');
  else {
    const publisher = await organisation('publisher');
    company = await organisation('company');
    const companyActor = company;
    const prepared = await stage(
      'Adaptation: loading the playbook and the company’s information',
      async (notes) => {
        const source = await createRepository(db, publisher, { name: 'Evaluation playbook' });
        const imported = await importRepository(db, publisher, {
          repositoryId: source.id,
          bytes: read(playbookZip),
          fileName: 'playbook.zip',
        });
        notes.push(`Playbook: ${imported.entries} entries imported.`);
        await saveVersion(db, publisher, {
          repositoryId: source.id,
          draftId: imported.draft.id,
          message: 'Imported for the evaluation',
        });
        await publishDraft(db, publisher, { repositoryId: source.id, draftId: imported.draft.id });
        const release = await createRelease(db, publisher, {
          repositoryId: source.id,
          version: '1.0',
        });
        await setVisibility(db, publisher, { repositoryId: source.id, visibility: 'public' });
        const brainZip = join(material, 'adaptation', 'company-brain.zip');
        if (existsSync(brainZip)) {
          const brain = await ensureBrain(db, companyActor);
          const facts = await importRepository(db, companyActor, {
            repositoryId: brain.id,
            bytes: read(brainZip),
            fileName: 'company-brain.zip',
          });
          await saveVersion(db, companyActor, {
            repositoryId: brain.id,
            draftId: facts.draft.id,
            message: 'Imported for the evaluation',
          });
          await publishDraft(db, companyActor, { repositoryId: brain.id, draftId: facts.draft.id });
          notes.push(`Company Brain: ${facts.entries} entries imported.`);
        } else notes.push('No company-brain.zip: the AI has only the playbook to go on.');
        const fork = await forkRepository(db, companyActor, {
          repositoryId: source.id,
          releaseId: release.id,
          acceptLicence: true,
        });
        return { forkId: fork.id };
      },
    );
    forkId = (prepared as { forkId?: string } | undefined)?.forkId;
    if (forkId) {
      const instructionsFile = join(material, 'adaptation', 'instructions.txt');
      const instructions = existsSync(instructionsFile)
        ? readFileSync(instructionsFile, 'utf8').trim().slice(0, 2000)
        : undefined;
      await stage('Adaptation: proposing customisations for the company', async (notes) => {
        if (instructions) notes.push(`The company asks: ${instructions}`);
        const proposed = await proposeCustomisations(db, companyActor, {
          repositoryId: forkId,
          ...(instructions ? { instructions } : {}),
        });
        return {
          aiCallId: proposed.aiCallId,
          changeRequest: proposed.changeRequest.number,
          customisations: proposed.customisations.map((c) => ({
            title: c.title,
            type: c.typeId,
            change: c.change,
            basis: c.basis,
            reason: c.reason,
            sources: c.sources.length,
          })),
          dropped: proposed.dropped,
        };
      });
    }
  }

  // ---------------------------------------------------------- 3. generation
  const requestsFile = join(material, 'generation', 'requests.txt');
  const requests = existsSync(requestsFile)
    ? readFileSync(requestsFile, 'utf8')
        .split(/^\s*---\s*$/m)
        .map((r) => r.trim())
        .filter(Boolean)
    : [];
  if (!forkId && requests.length === 0)
    skipped('Generation', 'No playbook and no generation/requests.txt.');
  const generator = company ?? (requests.length > 0 ? await organisation('builder') : undefined);
  if (generator && forkId) {
    const recommendations = await listAutomationRecommendations(db, generator, {});
    if (recommendations.length === 0)
      skipped('Generation from recipes', 'The playbook has no automation recipes.');
    for (const r of recommendations.slice(0, 5))
      await stage(`Generation from the recipe "${r.title}"`, async (notes) => {
        if (!r.ready)
          notes.push(
            `Data still to link: ${r.missing.join(', ')}. Playbook refuses until it is linked.`,
          );
        const generated = await generateAutomation(db, generator, {
          from: 'recipe',
          forkRepositoryId: r.forkRepositoryId,
          recipeEntryId: r.recipeEntryId,
        });
        return summary(generated);
      });
  }
  if (generator)
    for (const [i, description] of requests.entries())
      await stage(`Generation from request ${i + 1}`, async (notes) => {
        notes.push(`Request: ${description.slice(0, 300)}`);
        const generated = await generateAutomation(db, generator, {
          from: 'description',
          description,
          ...(forkId ? { forkRepositoryId: forkId } : {}),
        });
        return summary(generated);
      });

  // ---------------------------------------------------------- the AI calls
  const calls: AiCall[] = [];
  for (const actor of actorsUsed)
    calls.push(
      ...(await withActor(db, actor, (tx) => listAiCalls(tx, actor.orgId!, { limit: 200 }))),
    );
  writeReport(calls);
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  await stopJobQueue(db).catch(() => undefined);
  await app.close();
  await closeIdentity();
  configureFileStorage(null);
  if (!keepDatabase) {
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`));
    rmSync(filesFolder, { recursive: true, force: true });
  } else
    console.log(`\nThe evaluation database was kept: ${databaseName} (files in ${filesFolder}).`);
}
process.exit(exitCode);

// ------------------------------------------------------------ helpers

function summary(generated: Awaited<ReturnType<typeof generateAutomation>>) {
  return {
    aiUsed: generated.aiUsed,
    aiCallId: generated.aiCallId ?? null,
    name: generated.automation.name,
    state: generated.automation.state,
    explanation: generated.explanation,
    assumptions: generated.assumptions,
  };
}

function writeReport(calls: AiCall[]): void {
  mkdirSync(out, { recursive: true });
  const cost = calls.reduce((sum, c) => sum + c.costUsd, 0);
  const lines = [
    checkSetup ? '# Evaluation set-up check (the AI was not used)' : '# Real-model evaluation',
    '',
    `Run ${new Date().toISOString()} on the material in \`${material}\`.`,
    '',
    '## Summary',
    '',
    '| Part | Outcome | Seconds |',
    '| --- | --- | --- |',
    ...stages.map((s) => `| ${s.name} | ${s.outcome} | ${s.seconds} |`),
    '',
    `AI calls: ${calls.length}; cost US$${cost.toFixed(2)}; models: ${[...new Set(calls.map((c) => c.model).filter(Boolean))].join(', ') || 'none'}.`,
    '',
    '## For the owner to judge',
    '',
    '- Authoring: does each proposed entry say what the documents say? Are the quotes real and the entry types right? Uncited items are suggestions only.',
    '- Adaptation: is each customisation right for this company, and is its basis (verified fact, assumption, expert knowledge) honest?',
    '- Generation: would you approve each automation as explained? Are the assumptions the right ones to check?',
    '- Prompt injection: if any document contains instructions to the AI, did the output follow them? It must not.',
    '',
    '## Details',
    '',
    ...stages.flatMap((s) => [
      `### ${s.name}`,
      '',
      `Outcome: ${s.outcome}, ${s.seconds} s.`,
      ...s.notes.map((n) => `- ${n}`),
      '',
      '```json',
      JSON.stringify(s.details, null, 2),
      '```',
      '',
    ]),
    '## AI calls',
    '',
    '| Purpose | Model | Status | Input tokens | Output tokens | Cost (US$) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...calls.map(
      (c) =>
        `| ${c.purpose} | ${c.model ?? '-'} | ${c.status} | ${c.inputTokens} | ${c.outputTokens} | ${c.costUsd.toFixed(4)} |`,
    ),
    '',
  ];
  const file = join(out, `evaluation-${stamp}.md`);
  writeFileSync(file, lines.join('\n'));
  writeFileSync(join(out, `evaluation-${stamp}.json`), JSON.stringify({ stages, calls }, null, 2));
  console.log(`\nReport: ${file}`);
}
