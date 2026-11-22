/**
 * The guided capture interview (WP-24): one question per part of a playbook, each tied to the
 * base types (C2) its answer becomes. The questions are asked in this order; an answer is stored
 * as source material, never as content.
 */
import type { EntryTypeDefinition, RepositoryKind } from '@hub/contracts';

export interface CaptureQuestionDefinition {
  key: string;
  question: string;
  help: string;
  /** The entry types an answer to this question usually becomes, most likely first. */
  typeIds: readonly string[];
}

export const CAPTURE_QUESTIONS: readonly CaptureQuestionDefinition[] = [
  {
    key: 'problem',
    question: 'What business problem does your approach solve, and what should someone expect?',
    help: 'Describe the situation you are usually asked to fix, who it is for, and what changes when it works.',
    typeIds: ['hub.overview'],
  },
  {
    key: 'method',
    question: 'What is your method, and which beliefs does it rest on?',
    help: 'The principles you hold, and any framework you use to think the problem through.',
    typeIds: ['hub.principle', 'hub.framework'],
  },
  {
    key: 'inputs',
    question: 'What do you need to know before you start, and what do you assume?',
    help: 'The figures and documents you ask for, the settings each company must choose for itself, and the assumptions you make.',
    typeIds: ['hub.data-requirement', 'hub.parameter', 'hub.metric'],
  },
  {
    key: 'decisions',
    question: 'Which decisions do you make along the way, and how do you make them?',
    help: 'Rules such as: when this happens, do that; otherwise do something else. Include the exceptions.',
    typeIds: ['hub.decision-rule'],
  },
  {
    key: 'applicability',
    question:
      'Where does your approach work well, where does it fail, and when should someone take care?',
    help: 'The kinds of company, size, market or moment where it applies, and the warning signs that it will not.',
    typeIds: ['hub.applicability-condition'],
  },
  {
    key: 'steps',
    question: 'What are the steps, in order?',
    help: 'For each step: what to do, who does it, and what it produces.',
    typeIds: ['hub.process', 'hub.step'],
  },
  {
    key: 'automation',
    question: 'Which parts are repetitive or rule-based enough to run automatically?',
    help: 'Work that follows the same pattern every time: what starts it, what it needs, and what it saves.',
    typeIds: ['hub.automation-recipe'],
  },
];

/** A question as asked in a session, with the entry types it can become in this repository. */
export interface CaptureQuestion {
  key: string;
  question: string;
  help: string;
  typeIds: string[];
  answered: boolean;
}

/** The question with this key, if it is one of the interview's. */
export function captureQuestion(key: string): CaptureQuestionDefinition | undefined {
  return CAPTURE_QUESTIONS.find((q) => q.key === key);
}

/**
 * The entry types each question can become, limited to the active types of the registry that the
 * repository kind allows, in the order the questions list them.
 */
export function questionTypes(
  question: CaptureQuestionDefinition,
  types: readonly EntryTypeDefinition[],
  kind: RepositoryKind,
): string[] {
  return question.typeIds.filter((id) =>
    types.some((t) => t.id === id && t.status !== 'deprecated' && t.allowedIn.includes(kind)),
  );
}
