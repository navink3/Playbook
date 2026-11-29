import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** A dataset that does not exist, or that the person cannot see. */
export default function DataNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or you may not have access to it."
      action={<ButtonLink href="/data">Your data</ButtonLink>}
    />
  );
}
