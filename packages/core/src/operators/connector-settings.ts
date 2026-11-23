/**
 * Which server settings a connector definition may name (security review S-02). An OAuth
 * definition names the settings that hold its client id and secret. It may name only the two
 * settings called after its own app id, CONNECTOR_<APP_ID>_CLIENT_ID and
 * CONNECTOR_<APP_ID>_CLIENT_SECRET, so a definition can never reach another server setting (the
 * session key, the encryption key, the database address) or another app's client secret. The rule
 * is checked when a definition is published or seeded, and again by the connector code when the
 * settings are read, from a list holding only connector settings.
 */
import { TEST_CONNECTOR_ID, type ConnectorDefinition, type ValidationIssue } from '@hub/contracts';

/** The form of every connector setting: CONNECTOR_<APP_ID>_CLIENT_ID or _CLIENT_SECRET. */
export const CONNECTOR_SETTING_PATTERN = /^CONNECTOR_[A-Z][A-Z0-9_]*_CLIENT_(?:ID|SECRET)$/;

/** The two settings an app may use for its OAuth client id and secret, named after its id. */
export function connectorSettingNames(appId: string): {
  clientIdSetting: string;
  clientSecretSetting: string;
} {
  // App ids are lower case letters, digits and hyphens, so this is one-to-one.
  const stem = `CONNECTOR_${appId.toUpperCase().replace(/-/g, '_')}`;
  return { clientIdSetting: `${stem}_CLIENT_ID`, clientSecretSetting: `${stem}_CLIENT_SECRET` };
}

/** Whether a name is a connector setting at all (CONNECTOR_…_CLIENT_ID or _CLIENT_SECRET). */
export function isConnectorSettingName(name: string): boolean {
  return CONNECTOR_SETTING_PATTERN.test(name);
}

/** Whether a definition's OAuth settings are exactly the two named after its app id. */
export function usesOwnConnectorSettings(
  appId: string,
  auth: { clientIdSetting: string; clientSecretSetting: string },
): boolean {
  const expected = connectorSettingNames(appId);
  return (
    auth.clientIdSetting === expected.clientIdSetting &&
    auth.clientSecretSetting === expected.clientSecretSetting
  );
}

/**
 * Every problem with the settings a definition names: an OAuth definition must name exactly
 * CONNECTOR_<APP_ID>_CLIENT_ID and CONNECTOR_<APP_ID>_CLIENT_SECRET.
 */
export function connectorSettingIssues(definition: ConnectorDefinition): ValidationIssue[] {
  const auth = definition.auth;
  if (auth?.kind !== 'oauth2') return [];
  const expected = connectorSettingNames(definition.id);
  const issues: ValidationIssue[] = [];
  if (auth.clientIdSetting !== expected.clientIdSetting)
    issues.push({
      field: '/auth/clientIdSetting',
      code: 'invalid',
      message: `Client id setting: Use ${expected.clientIdSetting}. An app may use only the settings named after it.`,
    });
  if (auth.clientSecretSetting !== expected.clientSecretSetting)
    issues.push({
      field: '/auth/clientSecretSetting',
      code: 'invalid',
      message: `Client secret setting: Use ${expected.clientSecretSetting}. An app may use only the settings named after it.`,
    });
  return issues;
}

/**
 * The connector settings in an environment (by default process.env): only the names of the form
 * CONNECTOR_<APP_ID>_CLIENT_ID and _CLIENT_SECRET, never anything else the server holds.
 */
export function connectorSettingsFrom(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, string>> {
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(source))
    if (value && isConnectorSettingName(name)) settings[name] = value;
  return Object.freeze(settings);
}

/** The built-in test app comes with the Hub; it is never published from the operator console. */
export const UNPUBLISHABLE_CONNECTOR_IDS: readonly string[] = [TEST_CONNECTOR_ID];
