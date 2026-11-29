/** Finding steps in a spec: every step with where it sits, its number on screen and its parent. */
import type { Step } from '@playbook/contracts';

export interface StepInfo {
  step: Step;
  /** JSON Pointer to the step in the spec, e.g. /steps/3 or /steps/3/config/steps/0. */
  pointer: string;
  /** Its number on screen: "4", or "4.1" for the first step inside step 4. */
  number: string;
  /** Position in the list it sits in. */
  index: number;
  /** The list it sits in: the spec's steps, or a for-each's steps. */
  siblings: readonly Step[];
  /** The for-each it sits in, if any. */
  parent?: StepInfo;
}

/** Every step, in order, each for-each followed by the steps inside it. */
export function indexSteps(steps: readonly Step[]): StepInfo[] {
  const out: StepInfo[] = [];
  const walk = (list: readonly Step[], base: string, prefix: string, parent?: StepInfo) => {
    list.forEach((step, index) => {
      const info: StepInfo = {
        step,
        pointer: `${base}/${index}`,
        number: `${prefix}${index + 1}`,
        index,
        siblings: list,
        ...(parent ? { parent } : {}),
      };
      out.push(info);
      if (step.kind === 'for-each' && Array.isArray(step.config?.steps))
        walk(step.config.steps, `${info.pointer}/config/steps`, `${info.number}.`, info);
    });
  };
  walk(steps, '/steps', '');
  return out;
}

/** Steps by id; the first, where an id is used twice. */
export function stepsById(index: readonly StepInfo[]): Map<string, StepInfo> {
  const map = new Map<string, StepInfo>();
  for (const info of index) if (!map.has(info.step.id)) map.set(info.step.id, info);
  return map;
}

/** How a step is named in messages and explanations: `step 4 ("Send the invoice")`. */
export function stepName(info: StepInfo): string {
  return `step ${info.number} ("${info.step.label}")`;
}

/** The same, starting a sentence. */
export function stepSubject(info: StepInfo): string {
  return `Step ${info.number} ("${info.step.label}")`;
}
