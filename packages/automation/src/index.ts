/** @hub/automation: Automation validator, formulas, explain (WP-26); runner (WP-29); steps (WP-30). */

// ------------------------------------------------------------ formulas (the sandbox)
export {
  /** The limits every formula runs with unless a caller lowers them. */
  FORMULA_LIMITS,
  /** The JSONata functions formulas may use, by name without the `$`. */
  ALLOWED_FUNCTIONS,
  /** Every function built into JSONata 2.2, allowed or not. */
  JSONATA_FUNCTIONS,
  /** Built-in functions a formula may not use, refused when checked and when run. */
  REFUSED_FUNCTIONS,
  /** Field names a formula may not use. */
  REFUSED_NAMES,
  type AllowedFunction,
  type FormulaLimits,
} from './formulas/limits.js';
export {
  /** Checks a formula without running it: syntax, allowed functions and constructs, and what it refers to. */
  analyseFormula,
  /** Parses a formula, returning its tree or the syntax problem. */
  parseFormula,
  type FormulaAnalysis,
  type FormulaContext,
  type FormulaProblem,
  type FormulaProblemReason,
  type FormulaReference,
} from './formulas/analyse.js';
export {
  /** Works out a formula over plain data in the sandbox; VALIDATION_FAILED or LIMIT_REACHED when it cannot. */
  evaluateFormula,
  /** A formula evaluator with the given limits, for the runner to give steps (StepServices.evaluate). */
  createFormulaEvaluator,
  /** The limits a formula runs with: the defaults, lowered where asked. */
  resolveLimits,
  type EvaluateFormulaOptions,
  type FormulaEvaluator,
  type FormulaStopReason,
} from './formulas/evaluate.js';
