/**
 * What adaptation adds to the repository frame: the "Adapt to your company" action on the
 * organisation's own forks of a playbook.
 */
import { SlidersHorizontal } from 'lucide-react';
import { TERMS } from '@playbook/contracts';
import { ButtonLink } from '../../ui';
import { forkSourceOf } from '../collaboration/server';
import { repositoryContext } from '../repository/server';
import { adaptationPaths } from './labels';

/** "Adapt to your company", on the organisation's own forks of a playbook; nothing otherwise. */
export async function AdaptAction({ id }: { id: string }) {
  const context = await repositoryContext(id);
  if (context.outsider || context.repository.kind !== 'knowledge') return null;
  if (!(await forkSourceOf(id))) return null;
  return (
    <ButtonLink href={adaptationPaths.adapt(context.repository.id)} variant="primary">
      <SlidersHorizontal aria-hidden className="size-4" />
      {TERMS.adaptation.label}
    </ButtonLink>
  );
}
