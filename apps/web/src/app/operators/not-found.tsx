import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** The operator console for anyone outside an operator organisation, or something it cannot find. */
export default function OperatorsNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or you may not have access to it."
      action={<ButtonLink href="/">Home</ButtonLink>}
    />
  );
}
