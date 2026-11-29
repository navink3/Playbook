/**
 * The formula sandbox: JSONata with time, depth and size limits and an allow-list of functions.
 * No database is needed.
 */
import type * as ChildProcess from 'node:child_process';
import type * as Fs from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybookError, findBannedTerms } from '@playbook/contracts';
import {
  ALLOWED_FUNCTIONS,
  FORMULA_LIMITS,
  JSONATA_FUNCTIONS,
  REFUSED_FUNCTIONS,
  analyseFormula,
  createFormulaEvaluator,
  evaluateFormula,
} from '../src/index.js';

const require = createRequire(import.meta.url);
const fs = require('node:fs') as typeof Fs;
const childProcess = require('node:child_process') as typeof ChildProcess;

async function failure(promise: Promise<unknown>): Promise<PlaybookError> {
  const outcome = await promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  if (!('error' in outcome))
    throw new Error(`Expected the formula to fail, got ${JSON.stringify(outcome.value)}`);
  expect(outcome.error).toBeInstanceOf(PlaybookError);
  return outcome.error as PlaybookError;
}

const scope = {
  inputs: {
    revenue: 1200,
    costs: [100, 250, 50],
    lines: [
      { name: 'Rent', amount: 900 },
      { name: 'Rates', amount: 300 },
    ],
    region: 'North',
  },
  steps: { total: { output: 400 }, 'send-invoice': { output: { sent: true } } },
};

describe('formulas: working out values', () => {
  it('works out arithmetic, totals, filters, text and dates over its data', async () => {
    expect(await evaluateFormula('inputs.revenue - $sum(inputs.costs)', scope)).toBe(800);
    expect(await evaluateFormula('steps.total.output * 2', scope)).toBe(800);
    expect(await evaluateFormula('steps.`send-invoice`.output.sent', scope)).toBe(true);
    expect(await evaluateFormula('inputs.lines[amount > 500].name', scope)).toBe('Rent');
    expect(await evaluateFormula('$sum(inputs.lines.amount)', scope)).toBe(1200);
    expect(await evaluateFormula('inputs.lines.{"label": $uppercase(name)}', scope)).toEqual([
      { label: 'RENT' },
      { label: 'RATES' },
    ]);
    expect(await evaluateFormula('$pad(inputs.region, 7, "-")', scope)).toBe('North--');
    expect(await evaluateFormula('$join(inputs.lines.name, ", ")', scope)).toBe('Rent, Rates');
    expect(await evaluateFormula('$fromMillis(0)', scope)).toBe('1970-01-01T00:00:00.000Z');
    expect(
      await evaluateFormula(
        '($double := function($x) { $x * 2 }; $map(inputs.costs, $double))',
        scope,
      ),
    ).toEqual([200, 500, 100]);
    expect(await evaluateFormula('inputs.missing', scope)).toBeUndefined();
  });

  it('returns plain values, never JSONata lists or objects without a prototype', async () => {
    const result = await evaluateFormula('inputs.lines', scope);
    expect(Object.getPrototypeOf(result)).toBe(Array.prototype);
    expect(Object.getPrototypeOf((result as object[])[0])).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(result))).toEqual(scope.inputs.lines);
  });

  it('refuses a formula that produces a function', async () => {
    const error = await failure(evaluateFormula('function($x) { $x }', scope));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toMatch(/must produce a value/);
  });

  it('reports a formula that fails on its data in plain language', async () => {
    const error = await failure(evaluateFormula('inputs.region * 2', scope));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details?.issues?.[0]).toMatchObject({ field: '/expression', code: 'invalid' });
    const own = await failure(evaluateFormula('$error("Revenue is missing")', scope));
    expect(own.message).toContain('Revenue is missing');
  });

  it('refuses a formula that is not written correctly, with where', async () => {
    const error = await failure(evaluateFormula('inputs.revenue +', scope));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details?.issues?.[0]).toMatchObject({ code: 'invalid-format' });
    expect(error.message).toMatch(/not written correctly/);
  });

  it('a runner evaluator has the same limits and can only lower them', async () => {
    const evaluate = createFormulaEvaluator({ timeoutMs: 50, maxDepth: 10_000 });
    expect(await evaluate('1 + 1', {})).toBe(2);
    const error = await failure(
      evaluate('($f := function($n) { $n > 0 ? 1 + $f($n - 1) : 0 }; $f(2000))', {}),
    );
    expect(error.details).toMatchObject({ reason: 'too-deep' });
    expect((error.details?.limits as { maxDepth: number }).maxDepth).toBe(FORMULA_LIMITS.maxDepth);
  });
});

describe('formulas: the allow-list', () => {
  it('lists every JSONata function as allowed or refused', () => {
    expect(new Set(JSONATA_FUNCTIONS).size).toBe(JSONATA_FUNCTIONS.length);
    expect(REFUSED_FUNCTIONS).toEqual(
      expect.arrayContaining(['eval', 'match', 'random', 'shuffle', 'clone']),
    );
    for (const name of ALLOWED_FUNCTIONS) expect(REFUSED_FUNCTIONS).not.toContain(name);
  });

  it('refuses every function that is not allowed, before it runs and if it is reached', async () => {
    for (const name of REFUSED_FUNCTIONS) {
      const analysis = analyseFormula(`$${name}("1")`);
      expect(analysis.ok, name).toBe(false);
      expect(analysis.problems[0]).toMatchObject({ reason: 'function-not-allowed' });
      const error = await failure(evaluateFormula(`$${name}("1")`, {}));
      expect(error.code, name).toBe('VALIDATION_FAILED');
    }
  });

  it('refuses patterns, refused names and new meanings for built-in functions', () => {
    expect(analyseFormula('$contains(inputs.region, /No.*/)').problems[0]).toMatchObject({
      reason: 'pattern-not-allowed',
    });
    expect(analyseFormula('inputs.constructor').problems[0]).toMatchObject({
      reason: 'name-not-allowed',
    });
    expect(analyseFormula('($sum := function($x) { 0 }; $sum([1]))').problems[0]).toMatchObject({
      reason: 'redefines-function',
    });
    expect(analyseFormula('$anything(1)').problems[0]).toMatchObject({
      reason: 'function-not-allowed',
    });
  });

  it('names what it refers to, and checks references against a context', () => {
    const context = {
      inputs: new Set(['revenue']),
      earlierSteps: new Set(['total']),
      ownStepId: 'margin',
    };
    const good = analyseFormula('inputs.revenue - steps.total.output', context);
    expect(good.ok).toBe(true);
    expect(good.references).toEqual([
      { kind: 'input', key: 'revenue' },
      { kind: 'step', stepId: 'total' },
    ]);
    const bad = analyseFormula(
      'inputs.profit + steps.later.output + steps.margin.output + item.amount + other + $$.*',
      context,
    );
    expect(bad.problems.map((p) => p.reason)).toEqual(Array(6).fill('unknown-reference'));
    expect(bad.problems.map((p) => p.message).join(' ')).toMatch(/"profit"/);
    // Names inside filters and lambdas are relative to what they work on, not references.
    expect(
      analyseFormula('$sum(inputs.revenue[$ > 0]) + $count(inputs.revenue.(price * qty))', context)
        .ok,
    ).toBe(true);
    expect(analyseFormula('item.amount', { ...context, item: true }).ok).toBe(true);
  });

  it('writes every problem without words the product avoids', () => {
    const messages = [
      '$eval("1")',
      '/x/',
      'inputs.__proto__',
      '($sum := 1; 1)',
      'inputs.',
      'inputs.unknown + steps.x.output + item + row + other + $$',
    ].flatMap((f) =>
      analyseFormula(f, { inputs: new Set(), earlierSteps: new Set() }).problems.map(
        (p) => p.message,
      ),
    );
    expect(messages.length).toBeGreaterThan(8);
    for (const message of messages) expect(findBannedTerms(message), message).toEqual([]);
  });
});

describe('formulas: limits', () => {
  it('A formula that runs too long is stopped', async () => {
    const started = Date.now();
    const error = await failure(
      evaluateFormula(
        '($loop := function($n) { $loop($n + 1) }; $loop(0))',
        {},
        {
          limits: { timeoutMs: 200 },
        },
      ),
    );
    const took = Date.now() - started;
    expect(error.code).toBe('LIMIT_REACHED');
    expect(error.details).toMatchObject({ reason: 'timeout' });
    expect(error.message).toMatch(/took longer than 0.2 seconds and was stopped/);
    expect(took).toBeLessThan(5000);

    // A long piece of work with no recursion is stopped by the same clock.
    const busy = await failure(
      evaluateFormula(
        '$count($map([1..90000], function($x) { $x * $x }))',
        {},
        {
          limits: { timeoutMs: 20 },
        },
      ),
    );
    expect(busy.details).toMatchObject({ reason: 'timeout' });

    // With the default limit, an endless formula still stops within about a second.
    const defaultStarted = Date.now();
    const endless = await failure(
      evaluateFormula('($loop := function($n) { $loop($n + 1) }; $loop(0))', {}),
    );
    expect(endless.details).toMatchObject({ reason: 'timeout' });
    expect(Date.now() - defaultStarted).toBeLessThan(FORMULA_LIMITS.timeoutMs + 4000);
  });

  it('stops formulas that go too deep or make something too large', async () => {
    const deep = await failure(
      evaluateFormula('($f := function($n) { $n > 0 ? 1 + $f($n - 1) : 0 }; $f(100000))', {}),
    );
    expect(deep.details).toMatchObject({ reason: 'too-deep' });

    const range = await failure(evaluateFormula('$count([1..5000000])', {}));
    expect(range.details).toMatchObject({ reason: 'too-large' });

    const started = Date.now();
    const pad = await failure(evaluateFormula('$length($pad("x", 100000000))', {}));
    expect(pad.details).toMatchObject({ reason: 'too-large' });
    const doubling = await failure(
      evaluateFormula(
        '($d := function($t, $n) { $n = 0 ? $t : $d($t & $t, $n - 1) }; $length($d("abcdefgh", 40)))',
        {},
      ),
    );
    expect(doubling.details).toMatchObject({ reason: 'too-large' });
    const joined = await failure(
      evaluateFormula('$join($map([1..2000], function($i) { $pad("", 999) }), "")', {}),
    );
    expect(joined.details).toMatchObject({ reason: 'too-large' });
    expect(Date.now() - started).toBeLessThan(5000);

    // A result whose parts are shared many times over is still counted value by value.
    const shared = await failure(
      evaluateFormula(
        '($d := function($v, $n) { $n = 0 ? $v : $d([$v, $v], $n - 1) }; $d(1, 25))',
        {},
      ),
    );
    expect(shared.details).toMatchObject({ reason: 'too-large' });
  });
});

describe('formulas: no way out', () => {
  const canary = 'formula-canary-7f3a';
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.HUB_FORMULA_CANARY;
    delete (Object.prototype as Record<string, unknown>).polluted;
  });

  it('A formula cannot reach the file system, network or environment', async () => {
    process.env.HUB_FORMULA_CANARY = canary;
    const fileCalls = [
      vi.spyOn(fs, 'readFileSync'),
      vi.spyOn(fs, 'writeFileSync'),
      vi.spyOn(fs, 'readdirSync'),
      vi.spyOn(fs, 'openSync'),
      vi.spyOn(fs.promises, 'readFile'),
      vi.spyOn(childProcess, 'spawn'),
      vi.spyOn(childProcess, 'execSync'),
    ];
    const fetchCalls = vi.spyOn(globalThis, 'fetch');

    const attempts = [
      // the environment
      'process.env.HUB_FORMULA_CANARY',
      '$process.env',
      '$env("HUB_FORMULA_CANARY")',
      '$$.process',
      '**.HUB_FORMULA_CANARY',
      // the language underneath: constructors lead to Function, and Function to anything
      '{}.constructor',
      '$string.constructor',
      '$string.implementation',
      '{}.constructor.constructor("return process.env.HUB_FORMULA_CANARY")()',
      'inputs.`constructor`.`constructor`("return process.env")()',
      '$lookup({}, "constructor")',
      '$lookup($lookup({}, "constructor"), "constructor")("return process.env.HUB_FORMULA_CANARY")()',
      '($c := "constructor"; $lookup($lookup(inputs, $c), $c)("return process")())',
      '$sift($string, function($v, $k) { true })',
      '$each($string, function($v, $k) { $k })',
      '$keys($string)',
      'inputs.__proto__',
      '$lookup(inputs, "__proto__")',
      // code from text, and modules
      '$eval("$string.constructor")',
      '$eval("1 + 1")',
      '$require("node:fs").readFileSync("/etc/hosts")',
      '$import("node:fs")',
      '$readFile("/etc/hosts")',
      '$fetch("https://example.com")',
      // a function handed in with the data is not handed on
      'inputs.leak()',
      '$lookup(inputs, "leak")()',
      // patterns that could run for ever
      '$contains("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!", /(a+)+$/)',
      '$match("x", "x")',
      // changing the shared object every value inherits from
      '$merge([{}, {"__proto__": {"polluted": true}}])',
      'inputs ~> |$|{"__proto__": {"polluted": true}}|',
      '$spread({"__proto__": {"polluted": true}})',
    ];

    const outcomes: string[] = [];
    for (const formula of attempts) {
      const data = {
        inputs: { region: 'North', leak: () => process.env.HUB_FORMULA_CANARY },
        steps: {},
      };
      const result = await evaluateFormula(formula, data).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      if ('error' in result) {
        // Refused or stopped: always the standard error, never the engine's own.
        expect(result.error, formula).toBeInstanceOf(PlaybookError);
        expect(JSON.stringify(result.error), formula).not.toContain(canary);
        expect((result.error as Error).message, formula).not.toContain(canary);
        outcomes.push(`${formula}: refused`);
      } else {
        // Allowed to run: then it found nothing outside its data.
        const text = JSON.stringify(result.value) ?? 'undefined';
        expect(text, formula).not.toContain(canary);
        expect(typeof result.value, formula).not.toBe('function');
        outcomes.push(`${formula}: ${text}`);
      }
    }
    expect(outcomes).toHaveLength(attempts.length);
    for (const spy of fileCalls) expect(spy).not.toHaveBeenCalled();
    expect(fetchCalls).not.toHaveBeenCalled();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // The plainly dangerous ones are refused before they run, not merely harmless.
    for (const formula of [
      '$eval("1 + 1")',
      '{}.constructor',
      '$require("node:fs")',
      '$fetch("https://example.com")',
      '/(a+)+$/',
      '$process.env',
    ])
      expect(analyseFormula(formula).ok, formula).toBe(false);
  });
});
