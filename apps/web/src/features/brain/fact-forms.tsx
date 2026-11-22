'use client';

/** Small forms on a Company Brain fact: confirm an assumption, and remove the fact. */
import { Button } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { useFormAction } from '../repository/use-form-action';
import { confirmBrainEntryAction, removeBrainEntryAction } from './actions';

/** Confirms an assumption as a verified fact, stated now by the person confirming it. */
export function ConfirmFactForm({ entryId }: { entryId: string }) {
  const { state, pending, formProps } = useFormAction(confirmBrainEntryAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="entryId" value={entryId} />
      <p className="text-sm text-ink-muted">
        This is an assumption. Confirm it if you know it is true for your company: it becomes a
        verified fact, stated by you today. To rest it on company data instead, change the fact
        and add the dataset, document or app it comes from.
      </p>
      <Button type="submit" variant="primary" disabled={pending}>
        Confirm as a verified fact
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Removes a fact from the Company Brain. */
export function RemoveFactForm({ entryId }: { entryId: string }) {
  const { state, pending, formProps } = useFormAction(removeBrainEntryAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="entryId" value={entryId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        Remove from the Company Brain
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
