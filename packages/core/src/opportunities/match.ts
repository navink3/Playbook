/**
 * The scan's rules (change request 043), with no database access and no AI: how well each thing
 * the company has answers a playbook's data requirement, and what that makes of the playbook as a
 * whole. A requirement takes the best of the company's candidates, so adding company data can
 * only raise a requirement, and a playbook's fit, never lower them.
 */
import type {
  Candidate,
  Caution,
  CompanyInventory,
  DataKind,
  Fit,
  MatchStatus,
  Need,
  NeedCounts,
  NeedMatch,
  Opportunity,
  PlaybookNeeds,
  RecipeFit,
  RequirementFit,
} from './model.js';

// ------------------------------------------------------------ words

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'each',
  'per',
  'all',
  'any',
  'its',
  'our',
  'your',
  'their',
  'this',
  'that',
  'these',
  'those',
  'into',
  'over',
  'by',
  'of',
  'to',
  'in',
  'on',
  'a',
  'an',
  'or',
  'is',
  'are',
  'be',
  'as',
  'at',
  'it',
]);

/** Words too general to tell one requirement from another, ignored in names but not in columns. */
const GENERIC_WORDS = new Set([
  'list',
  'data',
  'number',
  'total',
  'amount',
  'value',
  'record',
  'table',
  'figure',
  'detail',
]);

/** Business words that mean the same thing for matching, mapped to one. */
const SAME_AS: Record<string, string> = {
  sale: 'revenue',
  turnover: 'revenue',
  income: 'revenue',
  bill: 'invoice',
  client: 'customer',
  staff: 'employee',
  people: 'employee',
  headcount: 'employee',
  worker: 'employee',
  expense: 'cost',
  spend: 'cost',
  spending: 'cost',
  bank: 'cash',
  stock: 'inventory',
  supplier: 'vendor',
  wage: 'payroll',
  salary: 'payroll',
};

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('es') && !word.endsWith('ses')) return word.slice(0, -1);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The significant words of a text, lower case and stemmed, business synonyms made one. */
export function wordsOf(text: string | undefined, keepGeneric = false): Set<string> {
  const out = new Set<string>();
  for (const raw of (text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2 || STOP_WORDS.has(raw)) continue;
    const word = stem(raw);
    if (!keepGeneric && GENERIC_WORDS.has(word)) continue;
    out.add(SAME_AS[word] ?? word);
  }
  return out;
}

/** The share of `wanted` found in `have`, 0 to 1. */
function overlap(wanted: ReadonlySet<string>, have: ReadonlySet<string>): number {
  if (wanted.size === 0) return 0;
  let found = 0;
  for (const w of wanted) if (have.has(w)) found += 1;
  return found / wanted.size;
}

/** What each kind of system a company names is called, for matching where data usually is. */
const SYSTEM_KIND_WORDS: Record<string, string> = {
  accounting: 'accounting finance ledger bookkeeping',
  erp: 'erp enterprise resource planning',
  crm: 'crm customer relationship sales pipeline',
  hr: 'hr human resources payroll employee',
  banking: 'bank banking cash',
  inventory: 'inventory stock warehouse',
  ecommerce: 'ecommerce online shop store',
  communication: 'email messaging',
  spreadsheet: 'spreadsheet excel sheet',
  other: '',
};

// ------------------------------------------------------------ one requirement

/** How well each kind of company data answers each kind of requirement; absent: not at all. */
const KIND_FIT: Record<DataKind, Partial<Record<Candidate['dataKind'], number>>> = {
  number: { number: 1, quantity: 0.8 },
  quantity: { quantity: 1, number: 0.7 },
  table: { table: 1 },
  list: { table: 1, text: 0.5 },
  date: { date: 1 },
  text: { text: 1 },
  document: { text: 0.6 },
};

export interface MatchOptions {
  /** The dimension of a unit code (currency, duration…), for comparing units. */
  dimensionOf(unit: string): string | undefined;
}

const RANK: Record<MatchStatus, number> = { missing: 0, likely: 1, met: 2 };

function better(a: NeedMatch, b: NeedMatch): boolean {
  return RANK[a.status] > RANK[b.status] || (a.status === b.status && a.strength > b.strength);
}

function quote(text: string): string {
  return `“${text}”`;
}

/** How well one candidate answers one requirement. */
export function matchCandidate(need: Need, candidate: Candidate, options: MatchOptions): NeedMatch {
  const missing: NeedMatch = { status: 'missing', reasons: [], strength: 0 };
  const kindFit = KIND_FIT[need.dataKind][candidate.dataKind];
  if (kindFit === undefined) return missing;

  // A quantity in another kind of unit (hours for pounds) never answers it.
  let unitReason: string | undefined;
  let unitFit = 1;
  if (need.dataKind === 'quantity' && need.unit) {
    if (candidate.unit) {
      if (candidate.unit === need.unit) unitReason = `In ${need.unit}, as it asks.`;
      else {
        const a = options.dimensionOf(candidate.unit);
        const b = options.dimensionOf(need.unit);
        if (!a || !b || a !== b) return missing;
        unitReason = `In ${candidate.unit}; it asks for ${need.unit}, which can be converted.`;
        unitFit = 0.9;
      }
    } else unitFit = 0.8;
  }

  const wanted = wordsOf(need.title);
  const have = wordsOf(`${candidate.label} ${candidate.words}`);
  const nameFit = overlap(wanted.size > 0 ? wanted : wordsOf(need.description), have);
  const describedFit = overlap(wordsOf(need.description), have);

  let columnsFit = 0;
  const found: string[] = [];
  if (need.dataKind === 'table' && need.columns.length > 0 && candidate.columns) {
    const columns = candidate.columns.map((c) => wordsOf(c, true));
    for (const column of need.columns) {
      const words = wordsOf(column, true);
      if (words.size > 0 && columns.some((c) => overlap(words, c) >= 0.5)) found.push(column);
    }
    columnsFit = found.length / need.columns.length;
  }

  const sources = need.typicalSources.map((s) => wordsOf(s));
  const systemWords = wordsOf(candidate.system);
  const fromUsualPlace =
    candidate.system !== undefined && sources.some((s) => overlap(s, systemWords) > 0);

  const strength =
    kindFit *
    unitFit *
    Math.min(
      1,
      0.6 * Math.max(nameFit, columnsFit) +
        0.25 * Math.max(describedFit, columnsFit) +
        (fromUsualPlace ? 0.15 : 0),
    );
  const strongWording = nameFit >= 0.5 || columnsFit >= 0.6;
  const someWording = nameFit >= 0.25 || columnsFit >= 0.3 || (fromUsualPlace && describedFit > 0);
  const status: MatchStatus =
    kindFit === 1 && unitFit >= 0.9 && strongWording
      ? 'met'
      : someWording || (strongWording && kindFit < 1)
        ? 'likely'
        : 'missing';
  if (status === 'missing') return missing;

  const reasons: string[] = [];
  if (nameFit >= 0.25) reasons.push(`${quote(candidate.label)} matches its name.`);
  if (found.length > 0)
    reasons.push(
      `Has ${found.length} of the ${need.columns.length} columns it needs: ${found.join(', ')}.`,
    );
  if (unitReason) reasons.push(unitReason);
  if (fromUsualPlace)
    reasons.push(`It comes from ${candidate.system}, where this is usually found.`);
  if (kindFit < 1) reasons.push('It may need adjusting to the form the playbook asks for.');
  if (reasons.length === 0) reasons.push(`${quote(candidate.label)} looks related.`);
  return {
    status,
    candidate: { source: candidate.source, label: candidate.label, basis: candidate.basis },
    reasons,
    strength,
  };
}

/**
 * The best match among everything the company has. When nothing it has matches but a system it
 * says it uses is where the playbook says this is usually found, it is likely (no link yet).
 */
export function matchNeed(
  need: Need,
  inventory: Pick<CompanyInventory, 'candidates' | 'systems'>,
  options: MatchOptions,
): NeedMatch {
  let best: NeedMatch = { status: 'missing', reasons: [], strength: 0 };
  for (const candidate of inventory.candidates) {
    const match = matchCandidate(need, candidate, options);
    if (better(match, best)) best = match;
  }
  if (best.status !== 'missing') return best;

  const sources = need.typicalSources.map((s) => ({ text: s, words: wordsOf(s) }));
  for (const system of inventory.systems) {
    const words = wordsOf(
      `${system.name} ${system.vendor ?? ''} ${SYSTEM_KIND_WORDS[system.systemKind] ?? ''}`,
    );
    const usual = sources.find((s) => overlap(s.words, words) > 0);
    if (usual)
      return {
        status: 'likely',
        reasons: [
          `You use ${system.name}, and companies usually find this in ${usual.text}. Add it as data or connect the app to link it.`,
        ],
        strength: 0.2,
      };
  }
  return {
    status: 'missing',
    reasons: [
      'Nothing you have described or uploaded matches it.',
      ...(need.typicalSources.length > 0
        ? [`Companies usually find it in: ${need.typicalSources.join(', ')}.`]
        : []),
    ],
    strength: 0,
  };
}

// ------------------------------------------------------------ one playbook

export interface FitOptions extends MatchOptions {
  /** An industry code's name. */
  industryLabel(code: string): string;
}

function countNeeds(requirements: readonly RequirementFit[]): NeedCounts {
  const counts: NeedCounts = { total: 0, met: 0, likely: 0, missing: 0, essentialMissing: 0 };
  for (const r of requirements) {
    counts.total += 1;
    counts[r.match.status] += 1;
    if (r.essential && r.match.status !== 'met') counts.essentialMissing += 1;
  }
  return counts;
}

function industryCaution(
  playbook: PlaybookNeeds,
  inventory: CompanyInventory,
  options: FitOptions,
): Caution | undefined {
  if (playbook.industryCodes.length === 0 || inventory.industryLineage.length === 0)
    return undefined;
  if (playbook.industryCodes.some((code) => inventory.industryLineage.includes(code)))
    return undefined;
  const names = playbook.industryCodes.map((c) => options.industryLabel(c)).join(', ');
  return {
    kind: 'industry',
    text: `It was written for ${names}, not your industry. Check its advice still holds for you.`,
  };
}

const CONDITION_TEXT: Record<PlaybookNeeds['conditions'][number]['effect'], string> = {
  'applies-when': 'It applies when',
  'fails-when': 'It does not work when',
  'caution-when': 'Take care when',
};

/**
 * What a playbook's latest release makes of the company: each requirement's best match, the
 * fit, the cautions and the recipes it could switch on.
 *
 * Strong: it needs something, every essential requirement (every requirement, when none is marked
 * essential) is met, and it was written for the company's industry or names none. Partial: at
 * least half its requirements are met or likely (or it needs nothing and has no industry
 * caution). Low: the rest.
 */
export function opportunityOf(
  playbook: PlaybookNeeds,
  inventory: CompanyInventory,
  options: FitOptions,
  fork?: { repositoryId: string; name: string },
): Opportunity {
  const requirements: RequirementFit[] = playbook.needs.map((need) => ({
    entryId: need.entryId,
    title: need.title,
    essential: need.essential,
    dataKind: need.dataKind,
    ...(need.unit ? { unit: need.unit } : {}),
    match: matchNeed(need, inventory, options),
  }));
  const needs = countNeeds(requirements);
  const industry = industryCaution(playbook, inventory, options);
  const cautions: Caution[] = [
    ...(industry ? [industry] : []),
    ...playbook.conditions.map((c) => ({
      kind: 'condition' as const,
      entryId: c.entryId,
      text: `${CONDITION_TEXT[c.effect]}: ${c.title}.`,
    })),
  ];

  const essential = requirements.some((r) => r.essential)
    ? requirements.filter((r) => r.essential)
    : requirements;
  let fit: Fit;
  if (needs.total > 0 && !industry && essential.every((r) => r.match.status === 'met'))
    fit = 'strong';
  else if (needs.total === 0 ? !industry : (needs.met + needs.likely) * 2 >= needs.total)
    fit = 'partial';
  else fit = 'low';
  const base = needs.total === 0 ? 0.5 : (needs.met + 0.5 * needs.likely) / needs.total;
  const score = Math.max(0, Math.min(1, base - (industry ? 0.25 : 0)));

  const statusOf = new Map(requirements.map((r) => [r.entryId, r]));
  const recipes: RecipeFit[] = playbook.recipes.map((recipe) => {
    const missing = recipe.requires
      .map((id) => statusOf.get(id))
      .filter((r): r is RequirementFit => r !== undefined && r.match.status !== 'met')
      .map((r) => r.title);
    return { entryId: recipe.entryId, title: recipe.title, ready: missing.length === 0, missing };
  });

  return {
    repository: {
      id: playbook.repositoryId,
      name: playbook.name,
      ...(playbook.summary ? { summary: playbook.summary } : {}),
      ...(playbook.objective ? { objective: playbook.objective } : {}),
      industryCodes: playbook.industryCodes,
    },
    creator: playbook.creator,
    release: { id: playbook.release.id, version: playbook.release.version },
    fit,
    score,
    needs,
    cautions,
    recipes,
    ...(fork ? { fork } : {}),
    requirements,
  };
}

const FIT_ORDER: Record<Fit, number> = { strong: 0, partial: 1, low: 2 };

/** Best fit first, then the highest score, then by name. */
export function byFit<T extends { fit: Fit; score: number; repository: { name: string } }>(
  a: T,
  b: T,
): number {
  return (
    FIT_ORDER[a.fit] - FIT_ORDER[b.fit] ||
    b.score - a.score ||
    a.repository.name.localeCompare(b.repository.name)
  );
}
