'use server';

/**
 * Asking AI why a playbook fits the company (change request 043). The rule-based fit stands
 * without it; the AI's statements each cite the playbook's or the company's entries.
 */
import { appDatabase, explainOpportunity } from '@hub/core';
import { toHubErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import type { ExplanationState } from './explanation-state';
import { opportunityHref } from './labels';

export async function explainOpportunityAction(
  previous: FormState,
  form: FormData,
): Promise<ExplanationState> {
  const value = form.get('repositoryId');
  const repositoryId = typeof value === 'string' ? value : '';
  try {
    const { actor } = await requireOrganisation(opportunityHref(repositoryId));
    const out = await explainOpportunity(appDatabase(), actor, { repositoryId });
    return {
      version: (previous.version ?? 0) + 1,
      statements: out.statements.map((s) => ({ text: s.text, sourceCount: s.sources.length })),
    };
  } catch (error) {
    const shape = toHubErrorShape(error);
    if (shape.code === 'INTERNAL') console.error(error);
    return { error: shape };
  }
}
