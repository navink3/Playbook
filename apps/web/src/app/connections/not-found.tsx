import { ERROR_CODES, TERMS } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** A connection or app that does not exist, or that the person cannot see. */
export default function ConnectionNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or you may not have access to it."
      action={<ButtonLink href="/connections">{TERMS.connection.plural}</ButtonLink>}
    />
  );
}
