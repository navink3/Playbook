'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { AGENT_TOKEN_SCOPES, type TokenScope } from '@playbook/contracts';
import {
  Button,
  Checkbox,
  Field,
  Fieldset,
  Input,
  Panel,
  RadioGroup,
  Select,
  Textarea,
  describedBy,
} from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import {
  createAgentAction,
  createTokenAction,
  disableAgentAction,
  revokeTokenAction,
  type TokenFormState,
} from './actions';
import {
  CEILING_OPTIONS,
  DEFAULT_EXPIRY,
  EXPIRY_OPTIONS,
  SCOPES,
  SCOPE_DESCRIPTIONS,
  SCOPE_LABELS,
} from './labels';

/** The new token's secret, shown once, with a way to copy it and how to use it. */
function NewSecret({
  name,
  secret,
  apiAddress,
}: {
  name: string;
  secret: string;
  apiAddress: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Panel className="space-y-3 border-accent">
      <h3 className="text-base font-semibold text-ink">
        Copy your new token now. You will not see it again.
      </h3>
      <Field
        id="new-token"
        label={<span data-user-content>{name}</span>}
        hint="Keep it as safe as a password. Anyone holding it can act as set out above."
      >
        <div className="flex gap-2">
          <Input
            id="new-token"
            readOnly
            value={secret}
            className="font-mono"
            aria-describedby={describedBy('new-token', { hint: true })}
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(secret);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </Field>
      <p className="text-sm text-ink-muted">
        Give the tool this address, <code className="font-mono text-ink">{apiAddress}</code>, and
        the token. It sends the token with each request as{' '}
        <code className="font-mono text-ink">Authorization: Bearer</code> followed by the token.
      </p>
    </Panel>
  );
}

/** Create an access token for the person, or for an AI agent working for them. */
export function CreateTokenForm({
  agents,
  apiAddress,
}: {
  agents: readonly { id: string; name: string }[];
  apiAddress: string;
}) {
  const [state, action, pending] = useActionState<TokenFormState, FormData>(
    createTokenAction,
    EMPTY_FORM_STATE,
  );
  const [holder, setHolder] = useState('person');
  const [scopes, setScopes] = useState<TokenScope[]>(['read']);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) {
      form.current?.reset();
      setHolder('person');
      setScopes(['read']);
    }
  }, [state.version]);
  const forAgent = holder !== 'person';
  const allowed = (scope: TokenScope) => !forAgent || AGENT_TOKEN_SCOPES.includes(scope);
  const nameIssues = issuesFor(state, '/name');
  const scopeIssues = [
    ...issuesFor(state, '/scopes'),
    ...SCOPES.flatMap((_, i) => issuesFor(state, `/scopes/${i}`)),
  ];
  const holderOptions = [
    { value: 'person', label: 'You' },
    ...agents.map((a) => ({ value: a.id, label: `${a.name}, an AI agent working for you` })),
  ];
  return (
    <div className="space-y-4">
      <form ref={form} action={action} className="max-w-2xl space-y-4" noValidate>
        <Field
          id="token-name"
          label="Name"
          required
          hint="Say where it is used, such as the coding assistant on my laptop."
          issues={nameIssues}
        >
          <Input
            id="token-name"
            name="name"
            required
            invalid={nameIssues.length > 0}
            aria-describedby={describedBy('token-name', {
              hint: true,
              issues: nameIssues.length > 0,
            })}
          />
        </Field>
        <Fieldset
          id="token-holder"
          legend="Works as"
          hint="An AI agent works for you, never beyond your role or its own highest role, and cannot approve, accept changes or publish."
          issues={issuesFor(state, '/agentId')}
        >
          <input type="hidden" name="holder" value={holder} />
          <RadioGroup
            name="holder-choice"
            value={holder}
            options={holderOptions}
            onChange={(value) => {
              setHolder(value);
              if (value !== 'person') setScopes((s) => s.filter((x) => x !== 'admin'));
            }}
            direction="column"
          />
        </Fieldset>
        <Fieldset id="token-scopes" legend="What it may do" required issues={scopeIssues}>
          <div className="space-y-1.5">
            {SCOPES.map((scope) => (
              <div key={scope}>
                <Checkbox
                  id={`scope-${scope}`}
                  name="scopes"
                  value={scope}
                  checked={scopes.includes(scope)}
                  disabled={!allowed(scope)}
                  onChange={(e) =>
                    setScopes((s) =>
                      e.target.checked ? [...s, scope] : s.filter((x) => x !== scope),
                    )
                  }
                  label={
                    <>
                      <span className="font-medium">{SCOPE_LABELS[scope]}</span>
                      <span className="text-ink-muted">: {SCOPE_DESCRIPTIONS[scope]}</span>
                    </>
                  }
                />
              </div>
            ))}
          </div>
        </Fieldset>
        <Field id="token-expires" label="Lasts" issues={issuesFor(state, '/expiresAt')}>
          <Select id="token-expires" name="expires" defaultValue={DEFAULT_EXPIRY} className="w-56">
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <FormFeedback
          state={state}
          fields={[
            '/name',
            '/scopes',
            '/agentId',
            '/expiresAt',
            ...SCOPES.map((_, i) => `/scopes/${i}`),
          ]}
        />
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Creating…' : 'Create token'}
        </Button>
      </form>
      {state.secret && state.tokenName ? (
        <NewSecret name={state.tokenName} secret={state.secret} apiAddress={apiAddress} />
      ) : null}
    </div>
  );
}

/** Revoke an access token at once. */
export function RevokeTokenForm({ tokenId, name }: { tokenId: string; name: string }) {
  const [state, action, pending] = useActionState(revokeTokenAction, EMPTY_FORM_STATE);
  return (
    <form
      action={action}
      className="space-y-1"
      onSubmit={(e) => {
        if (!window.confirm(`Revoke ${name}? Anything using it stops working at once.`))
          e.preventDefault();
      }}
    >
      <input type="hidden" name="tokenId" value={tokenId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Revoke ${name}`}
      >
        Revoke
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Add an AI agent account (owners and admins). */
export function CreateAgentForm() {
  const [state, action, pending] = useActionState(createAgentAction, EMPTY_FORM_STATE);
  const [ceiling, setCeiling] = useState('editor');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) {
      form.current?.reset();
      setCeiling('editor');
    }
  }, [state.version]);
  const nameIssues = issuesFor(state, '/name');
  return (
    <form ref={form} action={action} className="max-w-2xl space-y-3" noValidate>
      <Field id="agent-name" label="Name" required issues={nameIssues}>
        <Input
          id="agent-name"
          name="name"
          required
          invalid={nameIssues.length > 0}
          aria-describedby={describedBy('agent-name', { issues: nameIssues.length > 0 })}
        />
      </Field>
      <Field
        id="agent-description"
        label="What it is for"
        issues={issuesFor(state, '/description')}
      >
        <Textarea id="agent-description" name="description" rows={2} />
      </Field>
      <Fieldset id="agent-ceiling" legend="Highest role" issues={issuesFor(state, '/roleCeiling')}>
        <input type="hidden" name="roleCeiling" value={ceiling} />
        <RadioGroup
          name="agent-ceiling-choice"
          value={ceiling}
          options={CEILING_OPTIONS}
          onChange={setCeiling}
          direction="column"
        />
      </Fieldset>
      <FormFeedback state={state} fields={['/name', '/description', '/roleCeiling']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Adding…' : 'Add AI agent'}
      </Button>
    </form>
  );
}

/** Turn an AI agent off; its tokens stop working. */
export function DisableAgentForm({ agentId, name }: { agentId: string; name: string }) {
  const [state, action, pending] = useActionState(disableAgentAction, EMPTY_FORM_STATE);
  return (
    <form
      action={action}
      className="space-y-1"
      onSubmit={(e) => {
        if (!window.confirm(`Turn off ${name}? Its access tokens stop working at once.`))
          e.preventDefault();
      }}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Turn off ${name}`}
      >
        Turn off
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
