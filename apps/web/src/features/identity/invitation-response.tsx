'use client';

import { useActionState } from 'react';
import { Button } from '../../ui';
import { acceptInvitationAction, declineInvitationAction } from './actions';
import { FormFeedback } from './form-feedback';
import { EMPTY_FORM_STATE } from './form-state';

/** Accept or decline an invitation to join an organisation. */
export function InvitationResponse({ invitationId }: { invitationId: string }) {
  const [accepted, accept, accepting] = useActionState(acceptInvitationAction, EMPTY_FORM_STATE);
  const [declined, decline, declining] = useActionState(declineInvitationAction, EMPTY_FORM_STATE);
  if (declined.done) return <FormFeedback state={declined} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <form action={accept}>
          <input type="hidden" name="invitationId" value={invitationId} />
          <Button type="submit" variant="primary" size="lg" disabled={accepting || declining}>
            {accepting ? 'Joining…' : 'Accept and join'}
          </Button>
        </form>
        <form action={decline}>
          <input type="hidden" name="invitationId" value={invitationId} />
          <Button type="submit" size="lg" disabled={accepting || declining}>
            Decline
          </Button>
        </form>
      </div>
      <FormFeedback state={accepted} />
      <FormFeedback state={declined} />
    </div>
  );
}
