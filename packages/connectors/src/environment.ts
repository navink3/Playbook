/**
 * What the connector services and runtime need from outside: the encryption keys, the builtin
 * handlers, the platform settings that hold OAuth client ids and secrets, the OAuth return address,
 * and the network. The default reads process.env; tests pass their own. Settings are read only from
 * the connector settings (CONNECTOR_<APP_ID>_CLIENT_ID and _CLIENT_SECRET), never from the whole
 * environment.
 */
import type { BuiltinToolHandler } from '@playbook/contracts';
import { connectorSettingsFrom, isConnectorSettingName } from '@playbook/core';
import { keyringFromEnvironment, type Keyring } from './credentials/keyring.js';
import { playbookTestApp } from './hub-test/hub-test.js';
import { defaultLookup, type AddressLookup } from './network/address-guard.js';
import { defaultTransport, type HttpTransport } from './network/transport.js';

export interface ConnectorEnvironment {
  /** Keys for credentials at rest. Read when first needed. */
  readonly keyring: Keyring;
  /** Builtin tool handlers by handler name. */
  readonly handlers: ReadonlyMap<string, BuiltinToolHandler>;
  /**
   * A connector setting by name, such as an OAuth client id named by a definition. Only names of
   * the form CONNECTOR_<APP_ID>_CLIENT_ID or _CLIENT_SECRET are ever answered.
   */
  setting(name: string): string | undefined;
  /** Where apps send the person back after signing in (the completeOAuth route). */
  readonly redirectUri: string;
  readonly transport: HttpTransport;
  readonly lookup: AddressLookup;
  now(): Date;
  /** How long an OAuth sign-in may take before its state expires. */
  readonly oauthStateTtlMs: number;
  /** Longest a single tool call may take. */
  readonly callTimeoutMs: number;
  /** Waits (for an app that says "slow down"); ends early, rejecting, when the call is cancelled. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

export interface ConnectorEnvironmentOptions {
  keyring?: Keyring;
  handlers?: readonly BuiltinToolHandler[];
  /** Where connector settings are read from; process.env by default. Only connector settings are kept. */
  settings?: Readonly<Record<string, string | undefined>>;
  redirectUri?: string;
  transport?: HttpTransport;
  lookup?: AddressLookup;
  now?: () => Date;
  oauthStateTtlMs?: number;
  callTimeoutMs?: number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Waits with a timer; rejects as soon as the signal is cancelled. */
export function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancelled);
      resolve();
    }, ms);
    const cancelled = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', cancelled, { once: true });
  });
}

/** Ten minutes. */
export const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_CALL_TIMEOUT_MS = 30 * 1000;
/** The completeOAuth route, relative to APP_URL. */
export const OAUTH_CALLBACK_PATH = '/api/v1/connections/oauth/callback';

/** A registry of builtin handlers by name. Throws if two share a name. */
export function createHandlerRegistry(
  handlers: readonly BuiltinToolHandler[],
): ReadonlyMap<string, BuiltinToolHandler> {
  const map = new Map<string, BuiltinToolHandler>();
  for (const handler of handlers) {
    if (map.has(handler.handler))
      throw new Error(`Two builtin handlers are named ${handler.handler}.`);
    map.set(handler.handler, handler);
  }
  return map;
}

/**
 * The connector environment. Anything not given comes from process.env (keys, settings, APP_URL),
 * the built-in test app's handlers, DNS and node:https.
 */
export function createConnectorEnvironment(
  options: ConnectorEnvironmentOptions = {},
): ConnectorEnvironment {
  let keyring = options.keyring;
  const settings = options.settings;
  const handlers = createHandlerRegistry(options.handlers ?? playbookTestApp.handlers);
  return {
    get keyring() {
      keyring ??= keyringFromEnvironment();
      return keyring;
    },
    handlers,
    // The connector settings are taken out of the source each time (the web app's settings can be
    // loaded after this is created); nothing outside that list is ever looked up.
    setting: (name) =>
      isConnectorSettingName(name)
        ? connectorSettingsFrom(settings ?? process.env)[name]
        : undefined,
    get redirectUri() {
      return (
        options.redirectUri ??
        `${(process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')}${OAUTH_CALLBACK_PATH}`
      );
    },
    transport: options.transport ?? defaultTransport,
    lookup: options.lookup ?? defaultLookup,
    now: options.now ?? (() => new Date()),
    oauthStateTtlMs: options.oauthStateTtlMs ?? DEFAULT_OAUTH_STATE_TTL_MS,
    callTimeoutMs: options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
    wait: options.wait ?? defaultWait,
  };
}
