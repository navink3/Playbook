/**
 * Asking questions (C9 Answers) to core/answers (WP-28). One operation: a question of one
 * repository the caller may read, or of the organisation's own Company Brain. Every statement in
 * the answer cites the entries it rests on, at the version they were read at; statements citing
 * nothing are never given, and an answer with nothing left says there is not enough information.
 * Without a model (or with a token that may not use AI) the answer is the matching entries
 * themselves, with no generated text. The MCP tool `ask_question` calls this operation.
 */
import { askQuestion, type AnswerView } from '@hub/core';
import { operations } from '../types';

/**
 * C9 Answer. Beyond it: the answer's `id`, each statement's `resolvedSources` (C4 ResolvedSource,
 * a label and a link that opens the entry at the version cited) and, when there is not enough
 * information, the plain-language `message`.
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
});

/** The C9 MCP tools for answers (packages/contracts/api/mcp-tools.json) and the operation each calls. */
export const ANSWER_MCP_TOOLS = {
  ask_question: 'askQuestion',
} as const satisfies Record<string, keyof typeof answerOperations>;
