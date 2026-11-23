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

// ------------------------------------------------------------ validate (C5 rules)
export {
  /** Every problem with a spec against C5 and its safety rules, or the validated spec; never throws for a bad spec. */
  validateSpec,
  /** validateSpec as an actor: app actions checked against their organisation's connections and grants. */
  validateSpecAsActor,
  /** The validated spec, or AUTOMATION_INVALID listing every issue. */
  requireValidSpec,
  /** AUTOMATION_INVALID listing every issue. */
  specInvalidError,
  /** The C9 ValidationResult shape of a validation, for validateAutomation. */
  validationResultForApi,
  type SpecValidation,
  type ValidateAsActorOptions,
  type ValidateSpecOptions,
  type ValidatedSpec,
} from './validate/validate.js';
export {
  /** Whether a value is `{ expr }`, an expression to work out. */
  isExpression,
  /** For each step, the steps approved on every path that reaches it. */
  coverage,
  /** Every expression in a step, with where it is. */
  expressionsOf,
  type ResolveBinding,
  type ValidatedStep,
} from './validate/rules.js';
export {
  /** Every C5 rule id, in contract order. */
  AUTOMATION_RULE_IDS,
  type AutomationRuleId,
  type SpecIssue,
  type SpecRule,
} from './validate/issues.js';
export {
  /** A ToolAccess over connections and the connector definition versions they were made with. */
  createToolAccess,
  /** The app actions the actor's organisation can use, read as the actor. */
  loadToolAccess,
  /** A ToolAccess with no connections. */
  NO_TOOLS,
  /** The risk of an app action, where it can be found; unknown ones count as consequential. */
  toolRiskOf,
  type ToolAccess,
  type ToolLookup,
} from './validate/tools.js';
export {
  /** Reads a five-field cron schedule, or says what is wrong with it. */
  parseSchedule,
  /** Problems with a schedule: unreadable, more often than allowed, or an unknown time zone. */
  checkSchedule,
  /** A schedule in plain language. */
  describeSchedule,
  /** The shortest time between two firings of a schedule, in minutes. */
  shortestGapMinutes,
  type Schedule,
  type ScheduleProblem,
} from './validate/schedule.js';
export {
  /** Every step in order, with its pointer, number on screen and parent for-each. */
  indexSteps,
  type StepInfo,
} from './validate/steps.js';

// ------------------------------------------------------------ explain
export {
  /** A plain-language explanation of an automation and each of its steps. */
  explain,
  /** When an automation runs, in plain language. */
  describeTrigger,
  /** Who a set of recipients is, in plain language. */
  describeRecipients,
  /** The C9 Explanation shape of an explanation, for explainAutomation. */
  explanationForApi,
  type ExplainOptions,
  type SpecExplanation,
  type StepExplanation,
} from './explain/explain.js';

// ------------------------------------------------------------ steps (WP-30)
export {
  /** Every built-in step executor, by the step kind it runs (all kinds but approval). */
  BUILT_IN_STEP_EXECUTORS,
  /** Step kinds the runner carries out itself rather than through an executor: approval. */
  RUNNER_STEP_KINDS,
  /** The built-in executors as a list, for registering with the runner. */
  builtInStepExecutors,
  /** The built-in executor for a step kind; undefined for kinds the runner carries out. */
  builtInStepExecutor,
  /** Read data: reads its source, keeps the rows its filter allows, checks the kind it gives. */
  readDataStep,
  /** Calculate: works out its formula; a number with a unit becomes a quantity. */
  calculateStep,
  /** Rule: the first rule whose condition holds gives the result, else the default. */
  ruleStep,
  /** Choose a path: says which step comes next, with the decision in plain language. */
  branchStep,
  /** For each: works out the items (at most maxItems) for the runner to repeat over. */
  forEachStep,
  /** AI task: a typed result from the AI gateway, marked as written by AI, with its sources. */
  aiTaskStep,
  /** Report: saves a report with its sources; simulated in a test run. */
  reportStep,
  /** Notify: an in-app message to roles and people; simulated in a test run. */
  notifyStep,
  /** Email: to members and outside addresses; simulated in a test run. */
  emailStep,
  /** App action: a tool call through the connector runtime; writes simulated in a test run. */
  connectorToolStep,
  /** The StepServices for one run, over core services, acting as the run's actor. */
  createStepServices,
  /** The JSON Schema an AI task's output fields compile to, with its citations. */
  aiOutputSchema,
  /** The services as HubStepServices when they offer more than C5 StepServices; null otherwise. */
  extended as extendedStepServices,
  /** A failed StepResult for any thrown value, with every problem in its message. */
  failed as failedStepResult,
  /** Runs a step's work, turning anything thrown into a failed result. */
  guarded as guardedStep,
  /** The failed StepResult of a step stopped before it ended. */
  stopped as stoppedStepResult,
  /** Error codes for failures that may pass if the step is tried again. */
  RETRYABLE_CODES,
  /** Longest failure message a step records. */
  MAX_FAILURE_MESSAGE_LENGTH,
  /** Most dataset rows a read-data step reads at once. */
  MAX_READ_ROWS,
  /** Most sources given to one AI task. */
  MAX_AI_SOURCES,
  /** Longest text the values given to an AI task may make. */
  MAX_AI_INPUT_CHARACTERS,
  /** What an AI task is logged as in ai_calls. */
  AI_TASK_PURPOSE,
  /** The label of the source holding the values an AI task was given. */
  AI_INPUTS_LABEL,
  /** The key an AI task's output carries to show AI wrote it. */
  AI_GENERATED_KEY,
  /** A step setting worked out: a formula evaluated, a literal as written. */
  resolveValue,
  /** Every value of a map of step settings, worked out. */
  resolveValues,
  /** The scope formulas see in a step: inputs, steps and the for-each item. */
  scopeOf,
  /** A value as plain text for a message, subject or email. */
  asText,
  /** Whether a value carries the AI-generated mark anywhere inside it. */
  carriesAiMark,
  /** Whether a condition holds; VALIDATION_FAILED unless it gives yes, no or nothing. */
  holds,
  /** Whether a value is of a C5 value kind. */
  isOfKind,
  /** Throws VALIDATION_FAILED unless a value is of the kind a step says it gives. */
  requireKind,
  /** Who a set of recipients is, in a sentence. */
  recipientsInWords,
  type AiGeneratedMark,
  type HubStepServices,
  type StepRun,
  type StepServicesOptions,
} from './steps/index.js';
// ------------------------------------------------------------ runner (WP-29)
export {
  /** A runner: advances runs step by step through registered step executors, recording everything. */
  createRunner,
  /** A registry of one step executor per kind. */
  createStepRegistry,
  /** Whether a value is a step executor registry. */
  isStepRegistry,
  /** Wraps step services with a run's limits on AI calls, cost and app calls. */
  limitedServices,
  /** A run's limits: the spec's, never above DEFAULT_LIMITS. */
  limitsOf,
  /** Step services with formulas only, for a runner given no others. */
  formulaOnlyServices,
  /** The error a run limit raises; the run ends whatever the step's error path says. */
  RunLimitReached,
  /** Whether an error is a run limit. */
  isRunLimit,
  /** The latest minute at or before a time when a cron schedule was due, in its time zone. */
  previousFiring,
  /** The worker's handlers for each job queue, for a database and runner. */
  automationJobHandlers,
  /** Starts working every automation job queue with a runner. */
  startAutomationWorker,
  type AdvanceOutcome,
  type AdvanceResult,
  type AnyStepExecutor,
  type CreateStepServices,
  type RunContext,
  type RunLimits,
  type RunUsage,
  type Runner,
  type RunnerOptions,
  type StepExecutorRegistry,
} from './runner/index.js';
