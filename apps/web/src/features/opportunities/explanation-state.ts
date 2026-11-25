/** What asking AI why a playbook fits hands back to its form. Safe for client components. */
import type { FormState } from '../identity/form-state';

export interface ExplanationState extends FormState {
  statements?: { text: string; sourceCount: number }[];
}
