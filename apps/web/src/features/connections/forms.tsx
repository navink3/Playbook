'use client';

/** The forms on the connected-app screens. Problems appear beside the fields they belong to. */
import { useId } from 'react';
import { Button, Checkbox, Field, Input } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor, type FormState } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  connectAppAction,
  disconnectAction,
  grantToolsAction,
  reconnectAction,
  renameConnectionAction,
  testConnectionAction,
} from './actions';

/** An access-key field an app asks for (C6 api-key sign-in). */
export interface KeyField {
  key: string;
  label: string;
  secret: boolean;
  description?: string;
}

function KeyFields({
  id,
  fields,
  state,
  disabled,
}: {
  id: string;
  fields: readonly KeyField[];
  state: FormState;
  disabled: boolean;
}) {
  return (
    <>
      {fields.map((field) => {
        const fieldId = `${id}-credential-${field.key}`;
        const issues = issuesFor(state, `/credentials/${field.key}`);
        return (
          <Field
            key={field.key}
            id={fieldId}
            label={field.label}
            {...(field.description ? { hint: field.description } : {})}
            required
            issues={issues}
          >
            <Input
              id={fieldId}
              name={`credential:${field.key}`}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              invalid={issues.length > 0}
              disabled={disabled}
              className="max-w-md"
            />
          </Field>
        );
      })}
    </>
  );
}

/** A detail the person gives about the account they are connecting (C6 account, "from person"). */
export interface AccountField {
  key: string;
  label: string;
  description?: string;
}

/** Which account to connect, for an app that asks before sending the person to sign in. */
function AccountFields({
  id,
  fields,
  state,
  disabled,
}: {
  id: string;
  fields: readonly AccountField[];
  state: FormState;
  disabled: boolean;
}) {
  return (
    <>
      {fields.map((field) => {
        const fieldId = `${id}-account-${field.key}`;
        const issues = issuesFor(state, `/account/${field.key}`);
        return (
          <Field
            key={field.key}
            id={fieldId}
            label={field.label}
            {...(field.description ? { hint: field.description } : {})}
            required
            issues={issues}
          >
            <Input
              id={fieldId}
              name={`account:${field.key}`}
              autoComplete="off"
              maxLength={500}
              invalid={issues.length > 0}
              disabled={disabled}
              {...(field.description ? { 'aria-describedby': `${fieldId}-hint` } : {})}
              className="max-w-md"
            />
          </Field>
        );
      })}
    </>
  );
}

function fieldPaths(fields: readonly KeyField[], account: readonly AccountField[] = []): string[] {
  return [
    '/name',
    ...fields.map((f) => `/credentials/${f.key}`),
    ...account.map((f) => `/account/${f.key}`),
  ];
}

/** Connects an app from the catalogue: a name for the connection, and its access details. */
export function ConnectForm({
  connectorId,
  appName,
  keyFields,
  accountFields = [],
  signsIn,
}: {
  connectorId: string;
  appName: string;
  keyFields: readonly KeyField[];
  /** What the app needs to know about the account before the person signs in to it. */
  accountFields?: readonly AccountField[];
  /** The app is connected by signing in to it, away from The Hub. */
  signsIn: boolean;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(connectAppAction);
  const nameIssues = issuesFor(state, '/name');
  return (
    <form {...formProps} className="space-y-4">
      <input type="hidden" name="connectorId" value={connectorId} />
      <Field
        id={`${id}-name`}
        label="Name"
        hint="How this connection is named in The Hub, for example the company or account it is for."
        required
        issues={nameIssues}
      >
        <Input
          id={`${id}-name`}
          name="name"
          defaultValue={appName}
          maxLength={80}
          invalid={nameIssues.length > 0}
          disabled={pending}
          className="max-w-md"
        />
      </Field>
      <KeyFields id={id} fields={keyFields} state={state} disabled={pending} />
      <AccountFields id={id} fields={accountFields} state={state} disabled={pending} />
      <FormFeedback state={state} fields={fieldPaths(keyFields, accountFields)} />
      <Button type="submit" variant="primary" disabled={pending}>
        {signsIn ? `Sign in to ${appName}` : 'Connect'}
      </Button>
    </form>
  );
}

/** Connects an existing connection again. */
export function ReconnectForm({
  connectionId,
  keyFields,
  accountFields = [],
  signsIn,
}: {
  connectionId: string;
  keyFields: readonly KeyField[];
  accountFields?: readonly AccountField[];
  signsIn: boolean;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(reconnectAction);
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="connectionId" value={connectionId} />
      <KeyFields id={id} fields={keyFields} state={state} disabled={pending} />
      <AccountFields id={id} fields={accountFields} state={state} disabled={pending} />
      <FormFeedback state={state} fields={fieldPaths(keyFields, accountFields)} />
      <Button type="submit" variant="primary" disabled={pending}>
        {signsIn ? 'Sign in again' : 'Connect again'}
      </Button>
    </form>
  );
}

/** Checks the connection's sign-in still works. */
export function TestForm({ connectionId }: { connectionId: string }) {
  const { state, pending, formProps } = useFormAction(testConnectionAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <Button type="submit" disabled={pending}>
        Check the connection
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Disconnects the app. */
export function DisconnectForm({ connectionId }: { connectionId: string }) {
  const { state, pending, formProps } = useFormAction(disconnectAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <p className="text-sm text-ink-muted">
        The Hub forgets its sign-in, and automations may no longer use it. Its history is kept.
      </p>
      <Button type="submit" variant="secondary" disabled={pending}>
        Disconnect
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Renames the connection. */
export function RenameForm({ connectionId, name }: { connectionId: string; name: string }) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(renameConnectionAction);
  const issues = issuesFor(state, '/name');
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="connectionId" value={connectionId} />
      <Field id={`${id}-name`} label="Name" required issues={issues}>
        <Input
          id={`${id}-name`}
          name="name"
          defaultValue={name}
          maxLength={80}
          invalid={issues.length > 0}
          disabled={pending}
        />
      </Field>
      <FormFeedback state={state} fields={['/name']} />
      <Button type="submit" disabled={pending}>
        Save the name
      </Button>
    </form>
  );
}

/** One tool of an app, with what it can do. */
export interface ToolChoice {
  id: string;
  name: string;
  description: string;
  risk: string;
  riskDescription: string;
  granted: boolean;
}

/** Chooses which of the app's tools automations may use. None are allowed until chosen here. */
export function PermissionsForm({
  connectionId,
  tools,
  canManage,
}: {
  connectionId: string;
  tools: readonly ToolChoice[];
  canManage: boolean;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(grantToolsAction);
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="connectionId" value={connectionId} />
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {tools.map((tool) => (
          <li key={tool.id} className="space-y-1 px-4 py-3">
            <Checkbox
              id={`${id}-tool-${tool.id}`}
              name="toolIds"
              value={tool.id}
              defaultChecked={tool.granted}
              disabled={!canManage || pending}
              label={<span className="font-medium text-ink">{tool.name}</span>}
            />
            <p className="pl-6 text-sm text-ink-muted">
              {tool.description} <span className="font-medium text-ink">{tool.risk}</span>:{' '}
              {tool.riskDescription}
            </p>
          </li>
        ))}
      </ul>
      <FormFeedback state={state} fields={['/toolIds']} />
      {canManage ? (
        <Button type="submit" variant="primary" disabled={pending}>
          Save permissions
        </Button>
      ) : null}
    </form>
  );
}
