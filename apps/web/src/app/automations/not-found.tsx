import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** An automation or run that does not exist, or that belongs to another organisation. */
export default function AutomationNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or it may belong to another organisation."
      action={<ButtonLink href="/automations">Your automations</ButtonLink>}
    />
  );
}
