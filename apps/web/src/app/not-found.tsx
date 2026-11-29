import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../ui';

export const metadata = { title: 'Not found' };

/**
 * Any address Playbook does not have, and every screen without a "not found" page of its own. Shown
 * inside the shell, in Playbook's own words.
 */
export default function NotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="Check the address. The page may have moved or been removed, or you may not have access to it."
      action={<ButtonLink href="/">Go to Home</ButtonLink>}
    />
  );
}
