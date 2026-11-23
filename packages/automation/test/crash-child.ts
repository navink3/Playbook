/**
 * A worker process for the crash test (runner.test.ts, acceptance test 2): it advances one run
 * with executors that write each call to a file, and hangs in the step named "slow", where the
 * test kills it with SIGKILL. Run with tsx: crash-child.ts <app url> <org id> <run id> <directory>.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StepExecutor } from '@hub/contracts';
import { createDatabase } from '@hub/db';
import { createRunner } from '../src/index.js';

const [url, orgId, runId, directory] = process.argv.slice(2) as [string, string, string, string];
const log = (line: string) => appendFileSync(join(directory, 'calls.log'), `${line}\n`);

const executors: StepExecutor[] = [
  {
    kind: 'notify',
    async execute(step) {
      log(step.id);
      return { status: 'succeeded', output: { told: true } };
    },
  },
  {
    kind: 'calculate',
    async execute(step, ctx) {
      log(step.id);
      if (step.id === 'slow') {
        writeFileSync(join(directory, 'hanging'), 'yes');
        await new Promise(() => {});
      }
      return {
        status: 'succeeded',
        output: await ctx.services.evaluate(step.config.expression, ctx.scope),
      };
    },
  },
];

const { db } = createDatabase(url, { max: 2 });
await createRunner({ executors }).advance(db, { orgId, runId });
log('finished');
process.exit(0);
