/**
 * Asking questions (Answers) to core/answers. Asking is a question of one repository the caller may
 * read, or of the organisation's own Company Brain. Every statement in the answer cites the entries
 * it rests on, at the version they were read at; statements citing nothing are never given, and an
 * answer with nothing left says there is not enough information. Without a model (or with a token
 * that may not use AI) the answer is the matching entries themselves, with no generated text. An
 * answer can be read again by the person who asked it (getAnswer). The MCP tools `ask_question` and
 * `get_answer` call these operations.
 */
import { askQuestion, getAnswer, type AnswerView } from '@playbook/core';
import { operations } from '../types';

/**
 * Answer: the answer's `id`, each statement's `resolvedSources` (ResolvedSource, a label and a link
 * that opens the entry at the version cited) and, when there is not enough information, the
 * plain-language `message`.
 */
function wireAnswer(answer: AnswerView) {
  return {
    id: answer.id,
    statements: answer.statements.map((s) => ({
      text: s.text,
      sources: s.sources,
      resolvedSources: s.resolvedSources,
    })),
    insufficient: answer.insufficient,
    aiUsed: answer.aiUsed,
    ...(answer.message ? { message: answer.message } : {}),
  };
}

export const answerOperations = operations({
  askQuestion: {
    handle: async ({ db, actor, body, options }) =>
      wireAnswer(await askQuestion(db, actor, body, options)),
  },

  getAnswer: {
    handle: async ({ db, actor, path, options }) =>
      wireAnswer(await getAnswer(db, actor, { answerId: path.answerId }, options)),
  },
});

/** The MCP tools for answers (packages/contracts/api/mcp-tools.json) and the operation each calls. */
export const ANSWER_MCP_TOOLS = {
  ask_question: 'askQuestion',
  get_answer: 'getAnswer',
} as const satisfies Record<string, keyof typeof answerOperations>;
