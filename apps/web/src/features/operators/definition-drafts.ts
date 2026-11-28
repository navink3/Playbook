/**
 * What the definition builders edit: an entry type or an app's listing as plain form values, and
 * the definition each makes. The builders send the definition as JSON, which the console's publish
 * actions read like the structured text operators can still write by hand. Core checks it as it
 * checks every definition; nothing here decides what is allowed.
 *
 * Safe for client components: no services, no contract data files.
 */

// ------------------------------------------------------------ entry types

export const FIELD_KINDS = [
  'text',
  'richText',
  'number',
  'boolean',
  'date',
  'datetime',
  'choice',
  'quantity',
  'unit',
  'industry',
  'reference',
  'dataSource',
  'file',
  'formula',
  'automationSpec',
  'group',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** The field kinds in screen words. */
export const FIELD_KIND_LABELS: Record<FieldKind, string> = {
  text: 'Text',
  richText: 'Formatted text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
  datetime: 'Date and time',
  choice: 'Choice from a list',
  quantity: 'Amount with a unit',
  unit: 'Unit',
  industry: 'Industry',
  reference: 'Link to another entry',
  dataSource: 'Link to company data',
  file: 'File',
  formula: 'Formula',
  automationSpec: 'Automation workflow',
  group: 'Group of fields',
};

export const CATEGORIES = ['knowledge', 'industry', 'adaptation', 'automation', 'company'] as const;
export const CATEGORY_LABELS: Record<(typeof CATEGORIES)[number], string> = {
  knowledge: 'Playbook knowledge',
  industry: 'Industry knowledge',
  adaptation: 'Adapting a playbook',
  automation: 'Automations',
  company: 'Company Brain',
};

export const REPOSITORY_KINDS = ['knowledge', 'brain', 'industry'] as const;
export const ALLOWED_IN_LABELS: Record<(typeof REPOSITORY_KINDS)[number], string> = {
  knowledge: 'Repositories',
  brain: 'Company Brain',
  industry: 'Industry knowledge',
};

export const DATA_SOURCES = ['brain-entry', 'dataset-column', 'connector-tool'] as const;
export const DATA_SOURCE_LABELS: Record<(typeof DATA_SOURCES)[number], string> = {
  'brain-entry': 'A Company Brain fact',
  'dataset-column': 'A column of a dataset',
  'connector-tool': 'A tool of a connected app',
};

export interface OptionDraft {
  value: string;
  label: string;
}

export interface FieldDraft {
  /** For React lists only; never sent. */
  uid: string;
  key: string;
  label: string;
  description: string;
  kind: FieldKind;
  required: boolean;
  many: boolean;
  maxItems: string;
  multiline: boolean;
  maxLength: string;
  integer: boolean;
  minimum: string;
  maximum: string;
  options: OptionDraft[];
  dimension: string;
  /** Entry type ids, or "*" for any type. */
  targetTypes: string[];
  sources: string[];
  /** Comma-separated media types, such as "application/pdf, text/csv". */
  mediaTypes: string;
  mode: 'template' | 'concrete';
  fields: FieldDraft[];
}

export interface TypeDraft {
  id: string;
  version: string;
  label: string;
  pluralLabel: string;
  description: string;
  category: (typeof CATEGORIES)[number];
  sharingClass: 'knowledge' | 'company-private';
  allowedIn: string[];
  titleField: string;
  singleton: boolean;
  fields: FieldDraft[];
}

let counter = 0;
const uid = () => `field-${(counter += 1)}`;

export function emptyField(kind: FieldKind = 'text'): FieldDraft {
  return {
    uid: uid(),
    key: '',
    label: '',
    description: '',
    kind,
    required: false,
    many: false,
    maxItems: '',
    multiline: false,
    maxLength: '',
    integer: false,
    minimum: '',
    maximum: '',
    options: [{ value: '', label: '' }],
    dimension: '',
    targetTypes: [],
    sources: [],
    mediaTypes: '',
    mode: 'template',
    fields: [],
  };
}

export function emptyType(): TypeDraft {
  return {
    id: '',
    version: '1',
    label: '',
    pluralLabel: '',
    description: '',
    category: 'knowledge',
    sharingClass: 'knowledge',
    allowedIn: ['knowledge'],
    titleField: '',
    singleton: false,
    fields: [{ ...emptyField('text'), required: true }],
  };
}

/** A number typed in a form: the number, the text as typed when it is not one, or left out. */
function numberOf(text: string): number | string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : trimmed;
}

function put(target: Record<string, unknown>, key: string, value: unknown) {
  if (value === undefined || value === '' || value === false) return;
  if (Array.isArray(value) && value.length === 0) return;
  target[key] = value;
}

/** The metamodel field a draft makes: only what its kind takes, nothing left empty. */
export function fieldDefinition(field: FieldDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {
    key: field.key.trim(),
    label: field.label.trim(),
    kind: field.kind,
  };
  put(out, 'description', field.description.trim());
  put(out, 'required', field.required);
  if (field.kind !== 'automationSpec') {
    put(out, 'many', field.many);
    if (field.many) put(out, 'maxItems', numberOf(field.maxItems));
  }
  switch (field.kind) {
    case 'text':
      put(out, 'multiline', field.multiline);
      put(out, 'maxLength', numberOf(field.maxLength));
      break;
    case 'richText':
      put(out, 'maxLength', numberOf(field.maxLength));
      break;
    case 'number':
      put(out, 'integer', field.integer);
      put(out, 'minimum', numberOf(field.minimum));
      put(out, 'maximum', numberOf(field.maximum));
      break;
    case 'choice':
      out.options = field.options
        .filter((o) => o.value.trim() || o.label.trim())
        .map((o) => ({ value: o.value.trim(), label: o.label.trim() }));
      break;
    case 'quantity':
      put(out, 'dimension', field.dimension);
      put(out, 'minimum', numberOf(field.minimum));
      put(out, 'maximum', numberOf(field.maximum));
      break;
    case 'unit':
      put(out, 'dimension', field.dimension);
      break;
    case 'reference':
      put(out, 'targetTypes', field.targetTypes);
      break;
    case 'dataSource':
      put(out, 'sources', field.sources);
      break;
    case 'file':
      put(
        out,
        'mediaTypes',
        field.mediaTypes
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean),
      );
      break;
    case 'automationSpec':
      out.mode = field.mode;
      break;
    case 'group':
      out.fields = field.fields.map(fieldDefinition);
      break;
  }
  return out;
}

/** The metamodel entry type definition a draft makes. */
export function typeDefinition(draft: TypeDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: draft.id.trim(),
    version: numberOf(draft.version) ?? '',
    label: draft.label.trim(),
    pluralLabel: draft.pluralLabel.trim(),
    description: draft.description.trim(),
    category: draft.category,
    sharingClass: draft.sharingClass,
    allowedIn: draft.allowedIn,
    titleField: draft.titleField,
    fields: draft.fields.map(fieldDefinition),
  };
  if (draft.singleton) out.singleton = true;
  return out;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const numberText = (value: unknown) => (typeof value === 'number' ? String(value) : '');
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** A draft of an existing field, to change in a type's next version. */
export function fieldDraftOf(field: Record<string, unknown>): FieldDraft {
  const kind = (FIELD_KINDS as readonly string[]).includes(text(field.kind))
    ? (field.kind as FieldKind)
    : 'text';
  const options = Array.isArray(field.options)
    ? (field.options as Record<string, unknown>[]).map((o) => ({
        value: text(o.value),
        label: text(o.label),
      }))
    : [];
  return {
    ...emptyField(kind),
    key: text(field.key),
    label: text(field.label),
    description: text(field.description),
    required: field.required === true,
    many: field.many === true,
    maxItems: numberText(field.maxItems),
    multiline: field.multiline === true,
    maxLength: numberText(field.maxLength),
    integer: field.integer === true,
    minimum: numberText(field.minimum),
    maximum: numberText(field.maximum),
    options: options.length > 0 ? options : [{ value: '', label: '' }],
    dimension: text(field.dimension),
    targetTypes: strings(field.targetTypes),
    sources: strings(field.sources),
    mediaTypes: strings(field.mediaTypes).join(', '),
    mode: field.mode === 'concrete' ? 'concrete' : 'template',
    fields: Array.isArray(field.fields)
      ? (field.fields as Record<string, unknown>[]).map(fieldDraftOf)
      : [],
  };
}

/** A draft of a type's next version: everything as it is, the version one higher. */
export function nextVersionDraft(definition: Record<string, unknown>): TypeDraft {
  const version = typeof definition.version === 'number' ? definition.version + 1 : 1;
  const base = emptyType();
  return {
    id: text(definition.id),
    version: String(version),
    label: text(definition.label),
    pluralLabel: text(definition.pluralLabel),
    description: text(definition.description),
    category: (CATEGORIES as readonly string[]).includes(text(definition.category))
      ? (definition.category as TypeDraft['category'])
      : base.category,
    sharingClass: definition.sharingClass === 'company-private' ? 'company-private' : 'knowledge',
    allowedIn: strings(definition.allowedIn),
    titleField: text(definition.titleField),
    singleton: definition.singleton === true,
    fields: Array.isArray(definition.fields)
      ? (definition.fields as Record<string, unknown>[]).map(fieldDraftOf)
      : [],
  };
}

// ------------------------------------------------------------ apps

export const APP_CATEGORIES = [
  'accounting',
  'erp',
  'crm',
  'hr',
  'banking',
  'inventory',
  'ecommerce',
  'communication',
  'documents',
  'data',
  'other',
] as const;

export interface CredentialFieldDraft {
  uid: string;
  key: string;
  label: string;
  secret: boolean;
}

export interface AppDraft {
  id: string;
  version: string;
  name: string;
  category: (typeof APP_CATEGORIES)[number];
  description: string;
  status: 'available' | 'not-yet-available';
  website: string;
  signIn: 'none' | 'api-key' | 'oauth2';
  apiKeyFields: CredentialFieldDraft[];
  headerName: string;
  headerField: string;
  headerPrefix: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Space- or comma-separated. */
  scopes: string;
  pkce: boolean;
  clientIdSetting: string;
  clientSecretSetting: string;
  baseUrl: string;
  /** The tools, as structured text (YAML or JSON): a list. Empty for none. */
  toolsText: string;
  /**
   * Settings the form does not show, kept as they are when an app's next version is built from
   * the one published: per-account values, an address template and its hosts, request headers.
   */
  extra: Record<string, unknown>;
  /** The same for the sign-in: how the client secret is sent, extra sign-in values. */
  authExtra: Record<string, unknown>;
}

/** The definition's settings the app form edits; anything else is carried in `extra`. */
const APP_FORM_KEYS = [
  'id',
  'version',
  'name',
  'category',
  'description',
  'status',
  'website',
  'auth',
  'baseUrl',
  'tools',
];
/** The same for an OAuth sign-in. */
const OAUTH_FORM_KEYS = [
  'kind',
  'authorizeUrl',
  'tokenUrl',
  'scopes',
  'pkce',
  'clientIdSetting',
  'clientSecretSetting',
];

/** The settings the form does not show, as words, for the note that says they are kept. */
export const EXTRA_SETTING_LABELS: Record<string, string> = {
  account: 'account details',
  baseUrlTemplate: 'an address that differs per account',
  baseUrlHosts: 'the hosts that address may use',
  headers: 'request headers',
  clientAuth: 'how the client secret is sent',
  authorizeParams: 'extra sign-in values',
};

export function emptyCredentialField(): CredentialFieldDraft {
  return { uid: uid(), key: '', label: '', secret: true };
}

export function emptyApp(): AppDraft {
  return {
    id: '',
    version: '1',
    name: '',
    category: 'other',
    description: '',
    status: 'not-yet-available',
    website: '',
    signIn: 'none',
    apiKeyFields: [{ ...emptyCredentialField(), key: 'apiKey', label: 'API key' }],
    headerName: '',
    headerField: '',
    headerPrefix: '',
    authorizeUrl: '',
    tokenUrl: '',
    scopes: '',
    pkce: true,
    clientIdSetting: '',
    clientSecretSetting: '',
    baseUrl: '',
    toolsText: '',
    extra: {},
    authExtra: {},
  };
}

/**
 * The connector definition a draft makes, with its tools as written (`tools` is the text, to be
 * read on the server like the rest of a definition written by hand).
 */
export function appDefinition(draft: AppDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: draft.id.trim(),
    version: numberOf(draft.version) ?? '',
    name: draft.name.trim(),
    category: draft.category,
    description: draft.description.trim(),
    status: draft.status,
  };
  put(out, 'website', draft.website.trim());
  if (draft.signIn === 'none') {
    if (draft.status === 'available') out.auth = { kind: 'none' };
  } else if (draft.signIn === 'api-key') {
    const auth: Record<string, unknown> = {
      kind: 'api-key',
      fields: draft.apiKeyFields.map((f) => ({
        key: f.key.trim(),
        label: f.label.trim(),
        secret: f.secret,
      })),
    };
    if (draft.headerName.trim())
      auth.header = {
        name: draft.headerName.trim(),
        field: draft.headerField.trim(),
        ...(draft.headerPrefix ? { prefix: draft.headerPrefix } : {}),
      };
    out.auth = auth;
  } else {
    out.auth = {
      ...draft.authExtra,
      kind: 'oauth2',
      authorizeUrl: draft.authorizeUrl.trim(),
      tokenUrl: draft.tokenUrl.trim(),
      scopes: draft.scopes
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      // PKCE is used unless a definition says not to, so only "off" is written.
      ...(draft.pkce ? {} : { pkce: false }),
      clientIdSetting: draft.clientIdSetting.trim(),
      clientSecretSetting: draft.clientSecretSetting.trim(),
    };
  }
  put(out, 'baseUrl', draft.baseUrl.trim());
  out.tools = [];
  // What the form does not show goes back as it was; account values belong to an OAuth sign-in.
  for (const [key, value] of Object.entries(draft.extra))
    if (key !== 'account' || draft.signIn === 'oauth2') out[key] = value;
  return out;
}

/** A draft of an app's next version: everything as it is, the version one higher. */
export function nextAppVersionDraft(
  definition: Record<string, unknown>,
  toolsText: string,
): AppDraft {
  const base = emptyApp();
  const auth = (definition.auth ?? {}) as Record<string, unknown>;
  const header = (auth.header ?? {}) as Record<string, unknown>;
  const fields = Array.isArray(auth.fields) ? (auth.fields as Record<string, unknown>[]) : [];
  return {
    ...base,
    id: text(definition.id),
    version: String(typeof definition.version === 'number' ? definition.version + 1 : 1),
    name: text(definition.name),
    category: (APP_CATEGORIES as readonly string[]).includes(text(definition.category))
      ? (definition.category as AppDraft['category'])
      : 'other',
    description: text(definition.description),
    status: definition.status === 'available' ? 'available' : 'not-yet-available',
    website: text(definition.website),
    signIn: auth.kind === 'api-key' ? 'api-key' : auth.kind === 'oauth2' ? 'oauth2' : 'none',
    apiKeyFields:
      fields.length > 0
        ? fields.map((f) => ({
            uid: uid(),
            key: text(f.key),
            label: text(f.label),
            secret: f.secret === true,
          }))
        : base.apiKeyFields,
    headerName: text(header.name),
    headerField: text(header.field),
    headerPrefix: text(header.prefix),
    authorizeUrl: text(auth.authorizeUrl),
    tokenUrl: text(auth.tokenUrl),
    scopes: strings(auth.scopes).join(' '),
    pkce: auth.kind === 'oauth2' ? auth.pkce !== false : base.pkce,
    clientIdSetting: text(auth.clientIdSetting),
    clientSecretSetting: text(auth.clientSecretSetting),
    baseUrl: text(definition.baseUrl),
    toolsText,
    extra: Object.fromEntries(
      Object.entries(definition).filter(([key]) => !APP_FORM_KEYS.includes(key)),
    ),
    authExtra:
      auth.kind === 'oauth2'
        ? Object.fromEntries(Object.entries(auth).filter(([key]) => !OAUTH_FORM_KEYS.includes(key)))
        : {},
  };
}

// ------------------------------------------------------------ problems, where they belong

export interface Issue {
  field: string;
  message: string;
}

/** The problems at a path of the definition (such as /fields/0/key), and anything inside it. */
export function issuesAt(issues: readonly Issue[], path: string, exact = false): string[] {
  return issues
    .filter((i) => i.field === path || (!exact && i.field.startsWith(`${path}/`)))
    .map((i) => i.message);
}
