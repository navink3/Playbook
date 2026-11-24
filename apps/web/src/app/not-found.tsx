import { ERROR_CODES } from '@hub/contracts';
import { ButtonLink, EmptyState } from '../ui';

export const metadata = { title: 'Not found' };

/**
 * Any address the Hub does not have, and every screen without a "not found" page of its own
 * (review after Wave 9, finding 8). Shown inside the shell, in the Hub's own words.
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
