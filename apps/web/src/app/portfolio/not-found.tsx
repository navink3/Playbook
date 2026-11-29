import { ERROR_CODES } from '@playbook/contracts';
import { ButtonLink, EmptyState } from '../../ui';

/** A portfolio the organisation does not run or belong to, or one that does not exist. */
export default function PortfolioNotFound() {
  return (
    <EmptyState
      title={ERROR_CODES.NOT_FOUND.message}
      explanation="It may have been removed, or your organisation may not be in it."
      action={<ButtonLink href="/portfolio">Your portfolios</ButtonLink>}
    />
  );
}
