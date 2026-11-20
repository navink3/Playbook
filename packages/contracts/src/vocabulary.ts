/**
 * C10 Vocabulary. The words people see. Code uses contract names; screens use these labels.
 * The product must read as an executive operating tool: no developer terms on screen.
 */

export const CONTRACT_VERSION_VOCABULARY = '1.0.0';

export interface Term {
  /** Name used in code and contracts. */
  internal: string;
  label: string;
  plural: string;
  /** One sentence, shown in help and empty states. */
  explanation: string;
}

export const TERMS = {
  repository: {
    internal: 'repository (kind knowledge)',
    label: 'Repository',
    plural: 'Repositories',
    explanation:
      'A package of business expertise: principles, processes, decision rules, metrics and automation recipes, with its full history.',
  },
  entry: {
    internal: 'entry',
    label: 'Entry',
    plural: 'Entries',
    explanation: 'One piece of a repository, such as a step, a rule or a metric.',
  },
  version: {
    internal: 'commit',
    label: 'Version',
    plural: 'Versions',
    explanation: 'A saved state of a repository. Every version can be opened exactly as it was.',
  },
  draft: {
    internal: 'branch (draft/<id>)',
    label: 'Draft',
    plural: 'Drafts',
    explanation:
      'Your working copy. Changes in a draft do not affect anyone until you publish them.',
  },
  release: {
    internal: 'release tag',
    label: 'Release',
    plural: 'Releases',
    explanation: 'A numbered version you publish for others to use, with notes on what changed.',
  },
  fork: {
    internal: 'fork',
    label: 'Fork',
    plural: 'Forks',
    explanation:
      "Your company's own private copy of a repository. You can adapt it freely and still take updates from the original.",
  },
  source: {
    internal: 'upstream',
    label: 'Source',
    plural: 'Sources',
    explanation: 'The repository your fork was taken from.',
  },
  update: {
    internal: 'pull from upstream (three-way merge)',
    label: 'Update from source',
    plural: 'Updates from source',
    explanation: 'A new release of the source. You see what it changes and choose what to take.',
  },
  changeRequest: {
    internal: 'pull request',
    label: 'Change request',
    plural: 'Change requests',
    explanation: 'Proposed changes, reviewed and approved before they are accepted.',
  },
  contribution: {
    internal: 'pull request to upstream',
    label: 'Contribution',
    plural: 'Contributions',
    explanation:
      "A change from your fork offered back to the source's author. Only knowledge is sent, never your company information.",
  },
  compare: {
    internal: 'diff',
    label: 'Compare',
    plural: 'Comparisons',
    explanation: 'What changed between two versions, in plain language.',
  },
  overlap: {
    internal: 'merge conflict',
    label: 'Overlapping change',
    plural: 'Overlapping changes',
    explanation: 'The same thing was changed in two places. You choose which version to keep.',
  },
  accept: {
    internal: 'merge',
    label: 'Accept changes',
    plural: 'Accept changes',
    explanation: 'Apply reviewed changes to the repository.',
  },
  brain: {
    internal: 'repository (kind brain)',
    label: 'Company Brain',
    plural: 'Company Brains',
    explanation: "Your company's private picture of how it operates. Never shared.",
  },
  industryPack: {
    internal: 'repository (kind industry)',
    label: 'Industry knowledge',
    plural: 'Industry knowledge',
    explanation:
      'What is typically true in an industry. Always labelled, never treated as a fact about your company.',
  },
  dataLink: {
    internal: 'hub.data-link entry',
    label: 'Data link',
    plural: 'Data links',
    explanation: 'Connects something a playbook needs to your own data.',
  },
  adaptation: {
    internal: 'adaptation',
    label: 'Adapt to your company',
    plural: 'Adaptations',
    explanation: 'Fit a repository to your company: link your data, fill gaps and adjust it.',
  },
  automation: {
    internal: 'automation',
    label: 'Automation',
    plural: 'Automations',
    explanation: 'A workflow built from your adapted knowledge. It runs only after approval.',
  },
  run: {
    internal: 'automation run',
    label: 'Run',
    plural: 'Runs',
    explanation: 'One time an automation ran, with everything it read, decided and did.',
  },
  connection: {
    internal: 'connection',
    label: 'Connected app',
    plural: 'Connected apps',
    explanation: 'An app your company has connected, with what automations may do in it.',
  },
  group: {
    internal: 'group',
    label: 'Portfolio',
    plural: 'Portfolios',
    explanation:
      'A set of companies that share repositories, such as a fund and its portfolio companies.',
  },
  agent: {
    internal: 'agent account',
    label: 'AI agent',
    plural: 'AI agents',
    explanation: 'An AI tool working for a named person, with the same review rules as people.',
  },
} as const satisfies Record<string, Term>;

/**
 * Words that must not appear in product text (labels, messages, help). Checked by a test over
 * every screen string (WP-04) and by the end-to-end suite. Whole words, ignoring case. This
 * applies to text the product writes, never to content people write in their playbooks.
 * Business words that git borrowed (upstream, downstream, checkout, head) are allowed.
 */
export const BANNED_TERMS = [
  'commit',
  'commits',
  'branch',
  'branches',
  'merge',
  'merged',
  'merging',
  'pull request',
  'pull requests',
  'diff',
  'diffs',
  'hash',
  'repo',
  'repos',
  'git',
  'rebase',
  'schema',
] as const;

/** Banned only in capitals, so "Head of Finance" and "sha" in a name are fine. */
export const BANNED_ACRONYMS = ['HEAD', 'JSON', 'SHA'] as const;

export function findBannedTerms(text: string): string[] {
  const found: string[] = [];
  for (const term of BANNED_TERMS) {
    if (new RegExp(`\\b${term.replace(/ /g, '\\s+')}\\b`, 'i').test(text)) found.push(term);
  }
  for (const term of BANNED_ACRONYMS) {
    if (new RegExp(`\\b${term}\\b`).test(text)) found.push(term);
  }
  return found;
}

/** Screen names for automation step kinds (C5). The internal kind names are never shown. */
export const STEP_KIND_LABELS = {
  'read-data': 'Read data',
  calculate: 'Calculate',
  rule: 'Apply rules',
  branch: 'Choose a path',
  'ai-task': 'AI task',
  approval: 'Approval',
  report: 'Report',
  notify: 'Notify',
  email: 'Email',
  'connector-tool': 'App action',
  'for-each': 'For each item',
} as const;

/** Status labels shown on screen. */
export const STATUS_LABELS = {
  automation: {
    draft: 'Draft',
    tested: 'Ready for approval',
    approved: 'Approved',
    active: 'Active',
    paused: 'Paused',
    retired: 'Retired',
  },
  automationInvalidated: 'Needs approval again',
  run: {
    queued: 'Waiting to start',
    running: 'Running',
    'waiting-for-approval': 'Waiting for approval',
    succeeded: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
  },
  changeRequest: { open: 'Open', merged: 'Accepted', closed: 'Closed' },
  basis: {
    'verified-fact': 'Verified',
    'industry-knowledge': 'Industry knowledge',
    assumption: 'Assumption',
    'expert-knowledge': 'From the author',
  },
  ai: {
    none: '',
    'ai-proposed': 'Suggested by AI',
    'ai-proposed-edited': 'Suggested by AI, edited',
  },
  visibility: { private: 'Private', shared: 'Shared', public: 'Public' },
  connection: {
    pending: 'Setting up',
    connected: 'Connected',
    error: 'Needs attention',
    disconnected: 'Disconnected',
  },
  connector: { available: 'Available', 'not-yet-available': 'Not yet available' },
} as const;
