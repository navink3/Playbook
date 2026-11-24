/** What generating an automation hands back to its form. Safe for client components. */
import type { FormState } from '../identity/form-state';

/** A proposal just saved as a draft: what it does and what it assumes, shown once. */
export interface ProposalSummary {
  automationId: string;
  name: string;
  /** What it does, in plain language: a summary, its inputs and each step. */
  explanation: string[];
  /** What it assumes, for the person to check before asking for approval. */
  assumptions: string[];
  /** AI proposed the workflow (a description, or a recipe with no workflow template). */
  aiUsed: boolean;
}

export interface GenerationState extends FormState {
  proposal?: ProposalSummary;
}

export const EMPTY_GENERATION_STATE: GenerationState = {};
