/**
 * Reads a formula without running it: does it parse, does it use only allowed functions and
 * constructs, and what does it refer to. Formulas are worked out over one document,
 * `{ inputs, steps, item }` (and `row` in a read-data filter), so a reference is a name at the
 * top of that document: `inputs.revenue`, `steps.total.output`, `item.amount`.
 */
import jsonata from 'jsonata';
import { findBannedTerms, LIMITS, type IssueCode } from '@playbook/contracts';
import { JSONATA_FUNCTIONS, REFUSED_NAMES, ALLOWED_FUNCTIONS } from './limits.js';

/** Why a formula was refused. */
export type FormulaProblemReason =
  | 'syntax'
  | 'too-long'
  | 'function-not-allowed'
  | 'pattern-not-allowed'
  | 'name-not-allowed'
  | 'redefines-function'
  | 'unknown-reference';

export interface FormulaProblem {
  reason: FormulaProblemReason;
  code: IssueCode;
  /** Plain language, naming what in the formula is wrong. */
  message: string;
  /** Character position in the formula, when known (0-based). */
  position?: number;
}

/** Something in the formula's document that a formula uses. */
export type FormulaReference =
  | { kind: 'input'; key: string }
  | { kind: 'step'; stepId: string }
  | { kind: 'item' }
  | { kind: 'row' }
  /** The whole of `inputs` or `steps`, not one of them. */
  | { kind: 'all-inputs' }
  | { kind: 'all-steps' };

/** What a formula may refer to, where it sits in a spec. */
export interface FormulaContext {
  /** Declared input keys. */
  inputs: ReadonlySet<string>;
  /** Steps that come before the formula's step, whose results it may use. */
  earlierSteps: ReadonlySet<string>;
  /** The step the formula belongs to, so using its own result can be named as such. */
  ownStepId?: string;
  /** Inside a for-each: `item` is the current item. */
  item?: boolean;
  /** In a read-data filter: `row` is the row being checked. */
  row?: boolean;
}

export interface FormulaAnalysis {
  ok: boolean;
  problems: FormulaProblem[];
  references: FormulaReference[];
}

interface Node {
  type: string;
  value?: unknown;
  position?: number;
  steps?: Node[];
  stages?: Node[];
  expressions?: Node[];
  arguments?: Node[];
  procedure?: Node;
  body?: Node;
  lhs?: Node | Node[][];
  rhs?: Node;
  expr?: Node;
  expression?: Node;
  condition?: Node;
  then?: Node;
  else?: Node;
  pattern?: Node;
  update?: Node;
  delete?: Node;
  terms?: { expression: Node }[];
  group?: { lhs: Node[][] };
  focus?: string;
  index?: string;
  predicate?: Node[];
}

const BUILT_IN = new Set<string>(JSONATA_FUNCTIONS);
const ALLOWED = new Set<string>(ALLOWED_FUNCTIONS);

/** A jsonata message that is safe to show: plain enough, and free of words the product avoids. */
function jsonataDetail(error: unknown): string | undefined {
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string' || message.length === 0 || message.length > 300) return undefined;
  if (findBannedTerms(message).length > 0) return undefined;
  return message.endsWith('.') ? message : `${message}.`;
}

/** Parses a formula. Returns the tree, or the syntax problem. */
export function parseFormula(expression: string): { ast: unknown } | { problem: FormulaProblem } {
  if (expression.length > LIMITS.formulaMaxLength)
    return {
      problem: {
        reason: 'too-long',
        code: 'too-long',
        message: `This formula is too long. Use at most ${LIMITS.formulaMaxLength} characters.`,
      },
    };
  try {
    return { ast: jsonata(expression).ast() };
  } catch (error) {
    const position = (error as { position?: unknown }).position;
    const detail = jsonataDetail(error);
    return {
      problem: {
        reason: 'syntax',
        code: 'invalid-format',
        message: [
          typeof position === 'number'
            ? `This formula is not written correctly near character ${position}.`
            : 'This formula is not written correctly.',
          detail,
        ]
          .filter(Boolean)
          .join(' '),
        ...(typeof position === 'number' ? { position } : {}),
      },
    };
  }
}

/** Every variable a formula binds itself: `$x := ...`, lambda parameters, `@$x` and `#$i`. */
function localNames(root: Node): Map<string, number | undefined> {
  const names = new Map<string, number | undefined>();
  visitAll(root, (node) => {
    if (
      node.type === 'bind' &&
      node.lhs &&
      !Array.isArray(node.lhs) &&
      node.lhs.type === 'variable'
    )
      names.set(String(node.lhs.value), node.lhs.position);
    if (node.type === 'lambda')
      for (const arg of node.arguments ?? [])
        if (arg.type === 'variable') names.set(String(arg.value), arg.position);
    if (typeof node.focus === 'string') names.set(node.focus, node.position);
    if (typeof node.index === 'string') names.set(node.index, node.position);
  });
  return names;
}

function children(node: Node): Node[] {
  const out: Node[] = [];
  const add = (n: unknown) => {
    if (n && typeof n === 'object' && typeof (n as Node).type === 'string') out.push(n as Node);
  };
  // In the order they appear in the formula, so references are listed that way.
  if (Array.isArray(node.lhs)) for (const pair of node.lhs) for (const n of pair) add(n);
  else add(node.lhs);
  add(node.procedure);
  for (const list of [node.steps, node.stages, node.expressions, node.arguments, node.predicate])
    for (const n of list ?? []) add(n);
  for (const n of [
    node.body,
    node.rhs,
    node.expr,
    node.expression,
    node.condition,
    node.then,
    node.else,
    node.pattern,
    node.update,
    node.delete,
  ])
    add(n);
  for (const term of node.terms ?? []) add(term.expression);
  for (const pair of node.group?.lhs ?? []) for (const n of pair) add(n);
  return out;
}

function visitAll(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const child of children(node)) visitAll(child, visit);
}

const ROOT_NAMES_HINT =
  'Formulas can use inputs, the results of earlier steps (steps), and inside "For each item" the current item (item).';

/**
 * Checks a formula without running it. With a context, also checks that it refers only to
 * declared inputs, earlier steps and, where it exists, the current item or row.
 */
export function analyseFormula(expression: string, context?: FormulaContext): FormulaAnalysis {
  const parsed = parseFormula(expression);
  if ('problem' in parsed) return { ok: false, problems: [parsed.problem], references: [] };
  const root = parsed.ast as Node;
  const problems: FormulaProblem[] = [];
  const references: FormulaReference[] = [];
  const locals = localNames(root);
  const reported = new Set<string>();
  const report = (key: string, problem: FormulaProblem) => {
    if (reported.has(key)) return;
    reported.add(key);
    problems.push(problem);
  };

  for (const [name, position] of locals)
    if (BUILT_IN.has(name))
      report(`redefine:${name}`, {
        reason: 'redefines-function',
        code: 'invalid',
        message: `This formula gives a new meaning to $${name}, which is not allowed. Choose another name.`,
        ...(position !== undefined ? { position } : {}),
      });

  // Constructs and names, anywhere in the formula.
  visitAll(root, (node) => {
    const position = node.position;
    const at = position !== undefined ? { position } : {};
    if (node.type === 'regex')
      report('regex', {
        reason: 'pattern-not-allowed',
        code: 'invalid',
        message:
          'Formulas cannot use patterns (regular expressions). Use $contains, $split or $replace with plain text.',
        ...at,
      });
    if (node.type === 'name' && REFUSED_NAMES.has(String(node.value)))
      report(`name:${String(node.value)}`, {
        reason: 'name-not-allowed',
        code: 'invalid',
        message: `This formula uses the name "${String(node.value)}", which formulas cannot use.`,
        ...at,
      });
    if (node.type === 'variable') {
      const name = String(node.value);
      // "" is the current value ($) and "$" the whole document ($$).
      if (name === '' || name === '$' || locals.has(name) || ALLOWED.has(name)) return;
      report(`function:${name}`, {
        reason: 'function-not-allowed',
        code: 'invalid',
        message: BUILT_IN.has(name)
          ? `This formula uses $${name}, which formulas cannot use.`
          : `This formula uses $${name}, which is not a function formulas can use or a name the formula sets itself.`,
        ...at,
      });
    }
  });

  // References: names read from the formula's document.
  const refKeys = new Set<string>();
  const addReference = (ref: FormulaReference) => {
    const key = JSON.stringify(ref);
    if (refKeys.has(key)) return;
    refKeys.add(key);
    references.push(ref);
  };
  const unknown = (key: string, message: string, position: number | undefined) => {
    if (!context) return;
    report(`ref:${key}`, {
      reason: 'unknown-reference',
      code: 'invalid-reference',
      message,
      ...(position !== undefined ? { position } : {}),
    });
  };

  /** A path or name that starts at the top of the document. */
  const visitRootPath = (steps: Node[]) => {
    let i = 0;
    // `$$.inputs` and `$.inputs` (at the top) read from the document too.
    while (steps[i]?.type === 'variable' && (steps[i]!.value === '$' || steps[i]!.value === ''))
      i++;
    const first = steps[i];
    if (!first) {
      if (i > 0)
        unknown(
          'whole',
          `This formula must name the inputs and steps it uses.`,
          steps[0]?.position,
        );
      return;
    }
    if (first.type === 'wildcard' || first.type === 'descendant') {
      unknown('whole', `This formula must name the inputs and steps it uses.`, first.position);
      return;
    }
    if (first.type !== 'name') {
      // Something else starts the path (a function, a block): it is visited normally.
      visit(first, true);
      for (const step of steps.slice(i + 1)) visit(step, false);
      return;
    }
    const top = String(first.value);
    const second = steps[i + 1];
    const member = second?.type === 'name' ? String(second.value) : undefined;
    if (top === 'inputs') {
      if (member === undefined) addReference({ kind: 'all-inputs' });
      else {
        addReference({ kind: 'input', key: member });
        if (context && !context.inputs.has(member))
          unknown(
            `input:${member}`,
            `This formula uses the input "${member}", which is not one of the automation's inputs.`,
            second?.position,
          );
      }
    } else if (top === 'steps') {
      if (member === undefined) addReference({ kind: 'all-steps' });
      else {
        addReference({ kind: 'step', stepId: member });
        if (context && member === context.ownStepId)
          unknown(
            `step:${member}`,
            `This formula uses the result of its own step ("${member}"). It can only use earlier steps.`,
            second?.position,
          );
        else if (context && !context.earlierSteps.has(member))
          unknown(
            `step:${member}`,
            `This formula uses the result of "${member}", which is not an earlier step.`,
            second?.position,
          );
      }
    } else if (top === 'item') {
      addReference({ kind: 'item' });
      if (context && !context.item)
        unknown(
          'item',
          'This formula uses the current item, which exists only inside "For each item".',
          first.position,
        );
    } else if (top === 'row') {
      addReference({ kind: 'row' });
      if (context && !context.row)
        unknown('row', 'This formula uses "row", which exists only in a filter.', first.position);
    } else {
      unknown(`top:${top}`, `This formula uses "${top}". ${ROOT_NAMES_HINT}`, first.position);
    }
    // Filters, sorting and later steps work on what the path found, not on the document.
    for (const stage of first.stages ?? []) visit(stage, false);
    for (const p of first.predicate ?? []) visit(p, false);
    for (const step of steps.slice(i + 1)) visit(step, false);
  };

  /** `atTop`: the node is worked out against the whole document. */
  const visit = (node: Node, atTop: boolean): void => {
    if (atTop && node.type === 'path' && node.steps) {
      visitRootPath(node.steps);
      for (const pair of node.group?.lhs ?? []) for (const n of pair) visit(n, false);
      return;
    }
    if (atTop && (node.type === 'name' || node.type === 'wildcard' || node.type === 'descendant')) {
      visitRootPath([node]);
      return;
    }
    if (node.type === 'path' && node.steps) {
      // A path that does not start at the top; `$$` inside it does.
      const [first, ...rest] = node.steps;
      if (first?.type === 'variable' && first.value === '$') visitRootPath(node.steps);
      else {
        if (first) visit(first, false);
        for (const step of rest) visit(step, false);
      }
      for (const pair of node.group?.lhs ?? []) for (const n of pair) visit(n, false);
      return;
    }
    if (atTop && node.type === 'variable' && (node.value === '$' || node.value === '')) {
      unknown('whole', 'This formula must name the inputs and steps it uses.', node.position);
      return;
    }
    if (!atTop && node.type === 'variable' && node.value === '$') {
      unknown('whole', 'This formula must name the inputs and steps it uses.', node.position);
      return;
    }
    if (node.type === 'name') {
      for (const stage of node.stages ?? []) visit(stage, false);
      return;
    }
    // Filters and sort terms of a step are relative to what the step found.
    if (node.type === 'filter' || node.type === 'sort' || node.type === 'transform') {
      for (const child of children(node)) visit(child, false);
      return;
    }
    for (const stage of node.stages ?? []) visit(stage, false);
    const stagesSet = new Set(node.stages ?? []);
    for (const child of children(node)) if (!stagesSet.has(child)) visit(child, atTop);
  };
  visit(root, true);

  return { ok: problems.length === 0, problems, references };
}
