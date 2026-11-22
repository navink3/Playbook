/**
 * Working out an adaptation from a version of the fork (pure: no database). The fork's entries
 * hold the playbook (data requirements, parameters, where it applies, automation recipes) and the
 * company's own entries beside them (data links and settings, C2 rule 2). What a link points at
 * is checked by the caller against the Company Brain, datasets and connections (load.ts).
 */
import type { Basis, Entry } from '@hub/contracts';
import type { TypeRegistry } from '@hub/ontology';
import { entryView } from '../repositories/entries.js';
import {
  ADAPTATION_TYPES,
  type Adaptation,
  type AdaptationGap,
  type AdaptationParameter,
  type AdaptationRequirement,
  type AdaptationStatus,
  type AdaptationSummary,
  type ApplicabilityWarning,
  type AutomationOpportunity,
} from './model.js';

/** What the caller found about one data link's target. */
export interface LinkCheck {
  /** Empty when everything the link points at exists and can be used. */
  problems: string[];
  /** What the linked data rests on. */
  evidenceBasis: Basis;
}

export interface AnalysisInput {
  registry: TypeRegistry;
  state: ReadonlyMap<string, Entry>;
  /** By data link entry id. A link with no check counts as usable. */
  linkChecks: ReadonlyMap<string, LinkCheck>;
}

export type Analysis = Pick<
  Adaptation,
  'status' | 'requirements' | 'gaps' | 'parameters' | 'warnings' | 'opportunities'
>;

/** How firmly a basis establishes something about this company, lowest first. */
const STRENGTH: Record<Basis, number> = {
  assumption: 0,
  'industry-knowledge': 1,
  'expert-knowledge': 1,
  'verified-fact': 2,
};

/** The weakest of some bases; undefined for none. */
export function weakestBasis(bases: readonly Basis[]): Basis | undefined {
  let weakest: Basis | undefined;
  for (const basis of bases)
    if (weakest === undefined || STRENGTH[basis] < STRENGTH[weakest]) weakest = basis;
  return weakest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The entry id of a reference value, if it is one. */
export function referenceId(value: unknown): string | undefined {
  return isRecord(value) && typeof value.entryId === 'string' ? value.entryId : undefined;
}

/** The entry ids of a list of reference values. */
export function referenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(referenceId).filter((id): id is string => id !== undefined))];
}

function entriesOf(
  registry: TypeRegistry,
  state: ReadonlyMap<string, Entry>,
  typeId: string,
): { entry: Entry; title: string }[] {
  return [...state.values()]
    .filter((e) => e.typeId === typeId)
    .map((entry) => ({ entry, title: entryView(registry, entry).title }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.entry.id.localeCompare(b.entry.id));
}

/** Company entries (links or settings) grouped by the playbook entry they point at, by id. */
function groupBy(
  state: ReadonlyMap<string, Entry>,
  typeId: string,
  field: string,
): Map<string, Entry[]> {
  const out = new Map<string, Entry[]>();
  const sorted = [...state.values()]
    .filter((e) => e.typeId === typeId)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const entry of sorted) {
    const target = referenceId(entry.data[field]);
    if (target === undefined) continue;
    out.set(target, [...(out.get(target) ?? []), entry]);
  }
  return out;
}

function listTitles(titles: readonly string[]): string {
  if (titles.length <= 1) return titles.join('');
  return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
}

function gapOf(requirement: AdaptationRequirement): AdaptationGap | null {
  if (requirement.linked) return null;
  if (requirement.status === 'link-broken')
    return {
      entryId: requirement.entryId,
      title: requirement.title,
      essential: requirement.essential,
      reason: 'link-broken',
      message: `The linked data can no longer be used: ${requirement.problems.join(' ')} Link it again.`,
    };
  return {
    entryId: requirement.entryId,
    title: requirement.title,
    essential: requirement.essential,
    reason: 'not-linked',
    message: requirement.essential
      ? 'The playbook cannot be applied without this. Link it to your company’s data.'
      : 'Link this to your company’s data.',
  };
}

function warningOf(
  condition: { entry: Entry; title: string },
  requirements: ReadonlyMap<string, AdaptationRequirement>,
): ApplicabilityWarning | null {
  const effect = typeof condition.entry.data.effect === 'string' ? condition.entry.data.effect : '';
  const inputs = referenceIds(condition.entry.data.inputs).filter((id) => requirements.has(id));
  const base = { entryId: condition.entry.id, title: condition.title, effect, inputs };
  const unlinked = inputs.map((id) => requirements.get(id)!).filter((r) => !r.linked);
  if (unlinked.length > 0)
    return {
      ...base,
      kind: 'cannot-check',
      basis: 'assumption',
      reason: `This cannot be checked yet: link ${listTitles(unlinked.map((r) => r.title))} to your company’s data first.`,
    };
  const evidence = weakestBasis(
    inputs.map((id) => requirements.get(id)!.evidenceBasis ?? 'verified-fact'),
  );
  if (evidence !== undefined && evidence !== 'verified-fact') {
    const unconfirmed = inputs
      .map((id) => requirements.get(id)!)
      .filter((r) => r.evidenceBasis !== undefined && r.evidenceBasis !== 'verified-fact')
      .map((r) => r.title);
    return {
      ...base,
      kind: 'rests-on-assumption',
      basis: evidence,
      reason: `This is checked with company information that is not confirmed (${listTitles(unconfirmed)}). Confirm it before relying on the playbook.`,
    };
  }
  const withData =
    inputs.length > 0
      ? ` Your linked data can show whether it is true: ${listTitles(inputs.map((id) => requirements.get(id)!.title))}.`
      : '';
  switch (effect) {
    case 'fails-when':
      return {
        ...base,
        kind: 'fails-when',
        basis: 'expert-knowledge',
        reason: `The author says the method does not work in this situation. Check whether it is true of your company before relying on the playbook.${withData}`,
      };
    case 'caution-when':
      return {
        ...base,
        kind: 'caution-when',
        basis: 'expert-knowledge',
        reason: `The author says to take care in this situation. Check whether it is true of your company.${withData}`,
      };
    default:
      // Applies when: shown until it can be checked against the company's verified data.
      if (inputs.length > 0) return null;
      return {
        ...base,
        kind: 'confirm-applies',
        basis: 'expert-knowledge',
        reason:
          'The method applies only in this situation, and none of your data shows it yet. Confirm it is true of your company.',
      };
  }
}

/** Requirements, gaps, parameters, warnings and opportunities of one version of a fork. */
export function analyseAdaptation(input: AnalysisInput): Analysis {
  const { registry, state, linkChecks } = input;
  const links = groupBy(state, ADAPTATION_TYPES.link, 'requirement');
  const settings = groupBy(state, ADAPTATION_TYPES.setting, 'parameter');

  const requirements: AdaptationRequirement[] = entriesOf(
    registry,
    state,
    ADAPTATION_TYPES.requirement,
  ).map(({ entry, title }) => {
    const own = links.get(entry.id) ?? [];
    const usable = own.filter((l) => (linkChecks.get(l.id)?.problems.length ?? 0) === 0);
    const shown = usable[0] ?? own[0];
    const problems =
      usable.length > 0
        ? []
        : [...new Set(own.flatMap((l) => linkChecks.get(l.id)?.problems ?? []))];
    const evidenceBasis = weakestBasis(
      usable.map((l) => linkChecks.get(l.id)?.evidenceBasis ?? 'verified-fact'),
    );
    return {
      entryId: entry.id,
      title,
      essential: entry.data.essential === true,
      linked: usable.length > 0,
      status: own.length === 0 ? 'not-linked' : usable.length > 0 ? 'linked' : 'link-broken',
      ...(shown ? { link: entryView(registry, shown) } : {}),
      linkIds: own.map((l) => l.id),
      problems,
      ...(evidenceBasis !== undefined ? { evidenceBasis } : {}),
    };
  });
  const byRequirement = new Map(requirements.map((r) => [r.entryId, r]));

  const gaps = requirements
    .map(gapOf)
    .filter((g): g is AdaptationGap => g !== null)
    // Essential gaps first, then by title.
    .sort((a, b) => Number(b.essential) - Number(a.essential) || a.title.localeCompare(b.title));

  const parameters: AdaptationParameter[] = entriesOf(
    registry,
    state,
    ADAPTATION_TYPES.parameter,
  ).map(({ entry, title }) => {
    const setting = settings.get(entry.id)?.[0];
    return {
      entryId: entry.id,
      title,
      set: setting !== undefined,
      ...(setting ? { value: entryView(registry, setting) } : {}),
    };
  });
  const setParameters = new Set(parameters.filter((p) => p.set).map((p) => p.entryId));

  const warnings = entriesOf(registry, state, ADAPTATION_TYPES.condition)
    .map((condition) => warningOf(condition, byRequirement))
    .filter((w): w is ApplicabilityWarning => w !== null);

  const opportunities: AutomationOpportunity[] = entriesOf(
    registry,
    state,
    ADAPTATION_TYPES.recipe,
  ).map(({ entry, title }) => {
    const missing = referenceIds(entry.data.requires).filter(
      (id) => !(byRequirement.get(id)?.linked ?? false),
    );
    return {
      recipeEntryId: entry.id,
      title,
      ready: missing.length === 0,
      missing,
      parametersNotSet: referenceIds(entry.data.parameters).filter((id) => !setParameters.has(id)),
    };
  });

  const status: AdaptationStatus =
    gaps.length === 0 && parameters.every((p) => p.set) ? 'complete' : 'in-progress';
  return { status, requirements, gaps, parameters, warnings, opportunities };
}

/** The counts kept in the adaptations row. */
export function summaryOf(analysis: Analysis, versionId: string): AdaptationSummary {
  return {
    versionId,
    requirements: analysis.requirements.length,
    linked: analysis.requirements.filter((r) => r.linked).length,
    gaps: analysis.gaps.length,
    essentialGaps: analysis.gaps.filter((g) => g.essential).length,
    parameters: analysis.parameters.length,
    set: analysis.parameters.filter((p) => p.set).length,
    warnings: analysis.warnings.length,
    opportunities: analysis.opportunities.length,
    ready: analysis.opportunities.filter((o) => o.ready).length,
    checkedAt: new Date().toISOString(),
  };
}
