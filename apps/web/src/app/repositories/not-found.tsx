import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** Anything in a repository the person cannot see, or that does not exist. */
export default function RepositoryNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or you may not have access to it."
      action={<ButtonLink href="/repositories">Your repositories</ButtonLink>}
    />
  );
}
