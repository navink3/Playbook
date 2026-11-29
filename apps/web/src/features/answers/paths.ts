/** Where the answer panel lives: a repository's home, or the Company Brain. Safe for client code. */
import type { AnswerScope } from '@playbook/core';

/** The screen a question of this scope is asked on. */
export function scopeHome(scope: AnswerScope): string {
  return scope.kind === 'brain'
    ? '/company'
    : `/repositories/${encodeURIComponent(scope.repositoryId)}`;
}

/** That screen showing an answer. */
export function answerHref(scope: AnswerScope, answerId: string): string {
  return `${scopeHome(scope)}?answer=${encodeURIComponent(answerId)}#answer`;
}
