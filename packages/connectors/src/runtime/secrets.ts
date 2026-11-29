/**
 * Keeping credentials out of errors. Anything a handler, an app or the network throws is rebuilt as
 * a PlaybookError whose message and details have every credential value removed, and whose original
 * error is dropped, so nothing secret can reach a log, an API response or a screen.
 */
import { PlaybookError, type Credentials } from '@playbook/contracts';

const HIDDEN = '[hidden]';

/** Every credential value worth hiding (at least four characters long). */
export function secretsOf(credentials: Credentials | null | undefined): string[] {
  if (!credentials) return [];
  const values =
    credentials.kind === 'api-key'
      ? Object.values(credentials.values)
      : credentials.kind === 'oauth2'
        ? [credentials.accessToken, credentials.refreshToken ?? '']
        : [];
  return values.filter((v) => typeof v === 'string' && v.length >= 4);
}

/** The text with every secret replaced. */
export function hideSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join(HIDDEN);
  return out;
}

/**
 * The error as it may safely leave the connector runtime. A PlaybookError keeps its code, field and
 * details with secrets hidden; anything else becomes CONNECTION_FAILED. The cause is never kept.
 */
export function safeError(error: unknown, secrets: readonly string[]): PlaybookError {
  if (!(error instanceof PlaybookError)) return new PlaybookError('CONNECTION_FAILED');
  const details =
    error.details === undefined
      ? undefined
      : (JSON.parse(
          hideSecrets(JSON.stringify(error.details), secrets),
        ) as PlaybookError['details']);
  return new PlaybookError(error.code, {
    message: hideSecrets(error.message, secrets),
    ...(error.field !== undefined ? { field: hideSecrets(error.field, secrets) } : {}),
    ...(details !== undefined ? { details } : {}),
  });
}
