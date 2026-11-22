/** What authoring adds to the repository frame: the "Capture your expertise" action for editors. */
import { MessageSquareText } from 'lucide-react';
import { ButtonLink } from '../../ui';
import { repositoryContext } from '../repository/server';
import { canCapture, capturePaths } from './server';

/** "Capture your expertise", for people who may capture into this playbook; nothing otherwise. */
export async function CaptureAction({ id }: { id: string }) {
  const context = await repositoryContext(id);
  if (!canCapture(context)) return null;
  return (
    <ButtonLink href={capturePaths.capture(context.repository.id)}>
      <MessageSquareText aria-hidden className="size-4" />
      Capture your expertise
    </ButtonLink>
  );
}
