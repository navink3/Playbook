/**
 * Screen words and small rules for the repository screens. Safe for client components: no
 * services, no contract data files.
 */
import {
  ACTIONS,
  PlaybookError,
  TERMS,
  compareReleaseVersions,
  decisionFor,
  parseReleaseVersion,
  type Action,
  type Licence,
  type OrgRole,
  type RepositoryKind,
} from '@playbook/contracts';

/** Licences in the order they are offered, with a plain description of each. */
export const LICENCE_OPTIONS: readonly { value: Licence; label: string; description: string }[] = [
  {
    value: 'hub-standard',
    label: 'Playbook standard licence',
    description: "Playbook's standard terms for companies that fork and adapt your work.",
  },
  {
    value: 'all-rights-reserved',
    label: 'All rights reserved',
    description: 'Others may read it where you share it. Every other use needs your permission.',
  },
  {
    value: 'cc-by-4.0',
    label: 'Creative Commons Attribution',
    description: 'Anyone may use and adapt it, for any purpose, if they name you as the author.',
  },
  {
    value: 'cc-by-nc-4.0',
    label: 'Creative Commons Attribution, non-commercial',
    description: 'Anyone may use and adapt it if they name you, but not to make money from it.',
  },
  {
    value: 'cc-by-sa-4.0',
    label: 'Creative Commons Attribution, share-alike',
    description:
      'Anyone may use and adapt it if they name you and share their changes on the same terms.',
  },
];

export function licenceLabel(licence: Licence): string {
  return LICENCE_OPTIONS.find((l) => l.value === licence)?.label ?? licence;
}

/** Who can see a repository, explained. */
export const VISIBILITY_DESCRIPTIONS = {
  private: 'Only people in your organisation.',
  shared: 'Your organisation, plus the portfolios and organisations you share it with.',
  public: 'Everyone on Playbook. Others see only what you release.',
} as const;

/** The kind of repository, in screen words. */
export function kindLabel(kind: RepositoryKind): string {
  if (kind === 'brain') return TERMS.brain.label;
  if (kind === 'industry') return TERMS.industryPack.label;
  return 'Playbook';
}

/** An unsaved change in a draft, in screen words. */
export const CHANGE_LABELS = {
  added: 'New',
  changed: 'Changed',
  removed: 'Removed',
} as const;

/** An action's name in camel case, such as draftCreate for draft.create. */
type CamelCase<S extends string> = S extends `${infer Head}.${infer Tail}`
  ? `${Head}${Capitalize<CamelCase<Tail>>}`
  : S extends `${infer Head}-${infer Tail}`
    ? `${Head}${Capitalize<CamelCase<Tail>>}`
    : S;

/** A permission action named in camel case, so code naming an action never spells out internal words. */
export type ActionName = CamelCase<Action>;

function camelCase(action: string): string {
  return action.replace(/[.-](\w)/g, (_, letter: string) => letter.toUpperCase());
}

const ACTION_BY_NAME = new Map<string, Action>(ACTIONS.map((a) => [camelCase(a), a]));

/** The permission action with this camel-case name. */
export function actionNamed(name: ActionName): Action {
  const action = ACTION_BY_NAME.get(name);
  if (!action) throw new PlaybookError('INTERNAL', { message: `Unknown action ${name}.` });
  return action;
}

/**
 * Whether a role may take an action, from the permission matrix. "O" (own only) counts as allowed;
 * the service still checks ownership. Outsiders read as the reader principal.
 */
export function roleAllows(role: OrgRole | null, name: ActionName): boolean {
  const decision = decisionFor(actionNamed(name), role ?? 'reader');
  return decision === 'A' || decision === 'O';
}

/** Whether the role may change a draft started by someone else (draft.edit "A", not "O"). */
export function editsAnyDraft(role: OrgRole | null): boolean {
  return role !== null && decisionFor(actionNamed('draftEdit'), role) === 'A';
}

/**
 * The release number to suggest: 1.0 for the first release, otherwise the next minor number
 * after the latest (1.2 or 1.2.3 becomes 1.3).
 */
export function suggestReleaseNumber(latest: string | null | undefined): string {
  if (!latest) return '1.0';
  const parsed = parseReleaseVersion(latest);
  if (!parsed) return '1.0';
  return `${parsed[0]}.${parsed[1] + 1}`;
}

/** Whether a release number is valid and higher than the latest, for checking as people type. */
export function releaseNumberProblem(
  value: string,
  latest: string | null | undefined,
): string | null {
  if (!value.trim()) return 'This is required.';
  if (!parseReleaseVersion(value)) return 'Use a release number such as 1.0, 1.2 or 2.0.1.';
  if (latest && compareReleaseVersions(value, latest) <= 0)
    return `The release number must be higher than the last release, ${latest}.`;
  return null;
}

/** Splits text typed as one item per line or separated by commas into a tidy list. */
export function listFromText(text: string): string[] {
  const items = text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(items)];
}
