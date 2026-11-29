'use server';

/**
 * The answer panel's server action: asks the question through core/answers as the signed-in
 * person, then opens the answer on the same screen (`?answer=<id>`), so the answer can be
 * reloaded and the form works before the page is interactive.
 */
import { redirect } from 'next/navigation';
import { appDatabase, askQuestion } from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { answerHref, scopeHome } from './paths';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Asks a question of a repository or the Company Brain and shows the answer. */
export async function askQuestionAction(_previous: FormState, form: FormData): Promise<FormState> {
  const scope = {
    kind: text(form, 'scopeKind') === 'brain' ? ('brain' as const) : ('repository' as const),
    repositoryId: text(form, 'repositoryId'),
  };
  const { actor } = await requireOrganisation(scopeHome(scope));
  let answerId: string;
  try {
    answerId = (
      await askQuestion(appDatabase(), actor, { scope, question: text(form, 'question') })
    ).id;
  } catch (error) {
    const shape = toPlaybookErrorShape(error);
    if (shape.code === 'INTERNAL') console.error(error);
    return { error: shape };
  }
  redirect(answerHref(scope, answerId));
}
