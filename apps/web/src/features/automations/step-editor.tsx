'use client';

/**
 * The step editor: an automation's workflow built by hand with forms. When it runs, the inputs it
 * uses, and each step with settings for its kind, in order. Saving sends the whole workflow to
 * core, which checks it against the automation spec safety rules and lists every problem; each is
 * shown beside the step it is in, and all of them above the save button.
 */
import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type {
  AutomationInput,
  AutomationSpec,
  Binding,
  FieldDefinition,
  PlaybookErrorShape,
  OnError,
  Step,
  StepKind,
  Trigger,
  Value,
  ValueKind,
} from '@playbook/contracts';
import { VALUE_KINDS } from '@playbook/contracts';
import { Button, Checkbox, ErrorMessage, Field, FieldIssues, Fieldset, Select } from '../../ui';
import { useFormAction } from '../repository/use-form-action';
import { saveAutomationAction } from './actions';
import {
  FormulaField,
  LiteralField,
  RecipientsField,
  SelectField,
  TextField,
  ValueField,
  stepOption,
} from './fields';
import {
  BINDING_LABELS,
  EVENT_OPTIONS,
  STEP_KIND_HINTS,
  STEP_KIND_ORDER,
  TRIGGER_KIND_LABELS,
  VALUE_KIND_LABELS,
  stepKindLabel,
} from './labels';
import type { EditorChoices } from './server';
import {
  allStepIds,
  coverableSteps,
  issuesForStep,
  issuesUnder,
  laterSteps,
  listFromText,
  moveItem,
  nameFromWords,
  newBinding,
  newStep,
  removeItem,
  setAt,
  tidySpec,
  uniqueName,
} from './spec-draft';

type Update = (path: readonly (string | number)[], value: unknown) => void;

interface StepContext {
  spec: AutomationSpec;
  choices: EditorChoices;
  error: PlaybookErrorShape | undefined;
}

const VALUE_KIND_OPTIONS = VALUE_KINDS.map((k) => ({ value: k, label: VALUE_KIND_LABELS[k] }));

// ------------------------------------------------------------ when it runs

function TriggerEditor({
  trigger,
  onChange,
  choices,
  issues,
}: {
  trigger: Trigger;
  onChange: (trigger: Trigger) => void;
  choices: EditorChoices;
  issues: string[];
}) {
  const id = useId();
  return (
    <Fieldset id={id} legend="When it runs" issues={issues} boxed>
      <div className="space-y-3">
        <SelectField
          label="It runs"
          value={trigger.kind}
          options={Object.entries(TRIGGER_KIND_LABELS).map(([value, label]) => ({ value, label }))}
          onChange={(kind) =>
            onChange(
              kind === 'schedule'
                ? { kind: 'schedule', cron: '0 9 * * 1', timezone: 'Europe/London' }
                : kind === 'event'
                  ? { kind: 'event', event: 'dataset.updated' }
                  : { kind: 'manual' },
            )
          }
        />
        {trigger.kind === 'schedule' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Schedule"
              hint="Five parts: minute, hour, day of the month, month, day of the week. 0 9 * * 1 is 9am every Monday. At most once an hour."
              value={trigger.cron}
              required
              onChange={(cron) => onChange({ ...trigger, cron })}
            />
            <TextField
              label="Time zone"
              hint="For example Europe/London."
              value={trigger.timezone}
              required
              onChange={(timezone) => onChange({ ...trigger, timezone })}
            />
          </div>
        ) : null}
        {trigger.kind === 'event' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="When"
              value={trigger.event}
              options={EVENT_OPTIONS}
              onChange={(event) =>
                onChange({ kind: 'event', event: event as typeof trigger.event })
              }
            />
            {trigger.event === 'dataset.updated' ? (
              <SelectField
                label="Dataset"
                value={trigger.filter?.datasetId ?? ''}
                options={[
                  { value: '', label: 'Any dataset' },
                  ...choices.datasets.map((d) => ({ value: d.id, label: d.name })),
                ]}
                onChange={(datasetId) =>
                  onChange({
                    ...trigger,
                    ...(datasetId ? { filter: { datasetId } } : { filter: undefined }),
                  })
                }
              />
            ) : null}
            {trigger.event === 'brain.entry-changed' ? (
              <SelectField
                label="Company Brain entry"
                value={trigger.filter?.entryId ?? ''}
                options={[
                  { value: '', label: 'Any entry' },
                  ...choices.brainEntries.map((e) => ({ value: e.id, label: e.name })),
                ]}
                onChange={(entryId) =>
                  onChange({
                    ...trigger,
                    ...(entryId ? { filter: { entryId } } : { filter: undefined }),
                  })
                }
              />
            ) : null}
            {trigger.event === 'automation.run-succeeded' ? (
              <SelectField
                label="Automation"
                required
                value={trigger.filter?.automationId ?? ''}
                options={[
                  { value: '', label: 'Choose an automation' },
                  ...choices.automations.map((a) => ({ value: a.id, label: a.name })),
                ]}
                onChange={(automationId) =>
                  onChange({
                    ...trigger,
                    ...(automationId ? { filter: { automationId } } : { filter: undefined }),
                  })
                }
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </Fieldset>
  );
}

// ------------------------------------------------------------ where a value comes from

function BindingEditor({
  binding,
  onChange,
  choices,
  readOnly,
}: {
  binding: Binding;
  onChange: (binding: Binding) => void;
  choices: EditorChoices;
  /** Only tools that read, for inputs and read-data steps. */
  readOnly?: boolean;
}) {
  const kinds = (Object.keys(BINDING_LABELS) as Binding['kind'][]).filter(
    (k) => k !== 'requirement' || binding.kind === 'requirement',
  );
  const connection =
    binding.kind === 'connector-tool'
      ? choices.connections.find((c) => c.id === binding.connectionId)
      : undefined;
  return (
    <div className="space-y-3">
      <SelectField
        label="Comes from"
        value={binding.kind}
        options={kinds.map((k) => ({ value: k, label: BINDING_LABELS[k] }))}
        onChange={(kind) => onChange(newBinding(kind as Binding['kind']))}
      />
      {binding.kind === 'constant' ? (
        <LiteralField
          label="Value"
          value={binding.value}
          onChange={(value) => onChange({ kind: 'constant', value })}
        />
      ) : null}
      {binding.kind === 'brain-entry' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Company Brain fact"
            required
            value={binding.entryId}
            options={[
              { value: '', label: choices.brainEntries.length ? 'Choose a fact' : 'No facts yet' },
              ...choices.brainEntries.map((e) => ({ value: e.id, label: e.name })),
            ]}
            onChange={(entryId) => onChange({ ...binding, entryId })}
          />
          <TextField
            label="Field"
            hint="The name of one field of the fact, or leave empty for all of it."
            value={binding.field ?? ''}
            onChange={(field) => {
              const next = { kind: binding.kind, entryId: binding.entryId } as Binding & {
                field?: string;
              };
              if (field) next.field = field;
              onChange(next);
            }}
          />
        </div>
      ) : null}
      {binding.kind === 'dataset' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Dataset"
            required
            value={binding.datasetId}
            options={[
              {
                value: '',
                label: choices.datasets.length ? 'Choose a dataset' : 'No datasets yet',
              },
              ...choices.datasets.map((d) => ({ value: d.id, label: d.name })),
            ]}
            onChange={(datasetId) => onChange({ ...binding, datasetId })}
          />
          <TextField
            label="Columns"
            hint="Separated by commas, or leave empty for every column."
            value={(binding.columns ?? []).join(', ')}
            onChange={(text) => {
              const columns = listFromText(text);
              const next: Binding = { kind: 'dataset', datasetId: binding.datasetId };
              if (binding.version !== undefined) next.version = binding.version;
              if (columns.length) next.columns = columns;
              onChange(next);
            }}
          />
        </div>
      ) : null}
      {binding.kind === 'connector-tool' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label="Connected app"
            required
            value={binding.connectionId}
            options={[
              {
                value: '',
                label: choices.connections.length ? 'Choose an app' : 'No apps connected',
              },
              ...choices.connections.map((c) => ({ value: c.id, label: c.name })),
            ]}
            onChange={(connectionId) =>
              onChange({ kind: 'connector-tool', connectionId, toolId: '' })
            }
          />
          <SelectField
            label="Tool"
            required
            value={binding.toolId}
            options={[
              { value: '', label: 'Choose a tool' },
              ...(connection?.tools ?? [])
                .filter((t) => !readOnly || t.risk === 'read')
                .map((t) => ({ value: t.id, label: t.name })),
            ]}
            onChange={(toolId) => onChange({ ...binding, toolId })}
          />
        </div>
      ) : null}
      {binding.kind === 'parameter' || binding.kind === 'entry' ? (
        choices.entries.length ? (
          <SelectField
            label={binding.kind === 'parameter' ? 'Playbook setting' : 'Playbook entry'}
            required
            value={binding.entryId}
            options={[
              { value: '', label: 'Choose one' },
              ...choices.entries
                .filter((e) => binding.kind !== 'parameter' || e.typeId === 'hub.parameter')
                .map((e) => ({ value: e.id, label: e.name })),
            ]}
            onChange={(entryId) => onChange({ kind: binding.kind, entryId } as Binding)}
          />
        ) : (
          <p className="text-sm text-ink-muted">
            Save the automation first. Its repository&apos;s entries can then be chosen here.
          </p>
        )
      ) : null}
      {binding.kind === 'requirement' ? (
        <p className="text-sm text-ink-muted">
          This is linked to your own data when the automation is generated from a recipe. Choose
          where it comes from instead.
        </p>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------ inputs

function InputsEditor({
  inputs,
  onChange,
  choices,
  error,
}: {
  inputs: AutomationInput[];
  onChange: (inputs: AutomationInput[]) => void;
  choices: EditorChoices;
  error: PlaybookErrorShape | undefined;
}) {
  const add = () => {
    const key = uniqueName(
      'input',
      inputs.map((i) => i.key),
    );
    onChange([...inputs, { key, label: '', kind: 'number', binding: { kind: 'run-input' } }]);
  };
  return (
    <section className="space-y-3" aria-labelledby="automation-inputs">
      <div>
        <h3 id="automation-inputs" className="text-base font-semibold text-ink">
          Inputs
        </h3>
        <p className="text-sm text-ink-muted">
          The values it works with. Formulas use them as inputs followed by their name.
        </p>
      </div>
      {inputs.map((input, i) => (
        <InputCard
          key={i}
          index={i}
          input={input}
          choices={choices}
          issues={issuesUnder(error, `/inputs/${i}`)}
          onChange={(next) => onChange(inputs.map((x, n) => (n === i ? next : x)))}
          onRemove={() => onChange(removeItem(inputs, i))}
        />
      ))}
      <Button size="sm" onClick={add}>
        <Plus aria-hidden />
        Add an input
      </Button>
    </section>
  );
}

function InputCard({
  index,
  input,
  onChange,
  onRemove,
  choices,
  issues,
}: {
  index: number;
  input: AutomationInput;
  onChange: (input: AutomationInput) => void;
  onRemove: () => void;
  choices: EditorChoices;
  issues: string[];
}) {
  const id = useId();
  const setLabel = (label: string) => {
    const automatic =
      input.key === nameFromWords(input.label, input.key) || /^input\d*$/.test(input.key);
    onChange({
      ...input,
      label,
      ...(automatic && label ? { key: nameFromWords(label, input.key) } : {}),
    });
  };
  return (
    <Fieldset
      id={id}
      legend={`Input ${index + 1}${input.label ? `: ${input.label}` : ''}`}
      issues={issues}
      boxed
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="Name" value={input.label} required onChange={setLabel} />
        <TextField
          label="Name in formulas"
          value={input.key}
          required
          onChange={(key) => onChange({ ...input, key })}
        />
        <SelectField
          label="Kind of value"
          value={input.kind}
          options={VALUE_KIND_OPTIONS}
          onChange={(kind) => onChange({ ...input, kind: kind as ValueKind })}
        />
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {input.kind === 'quantity' ? (
          <TextField
            label="Unit"
            hint="For example GBP or kg."
            value={input.unit ?? ''}
            onChange={(unit) => onChange({ ...input, unit })}
          />
        ) : null}
        <Checkbox
          id={`${id}-required`}
          label="It must have a value"
          checked={input.required === true}
          onChange={(e) => onChange({ ...input, required: e.target.checked })}
          className="self-end"
        />
      </div>
      <div className="mt-3">
        <BindingEditor
          binding={input.binding}
          choices={choices}
          readOnly
          onChange={(binding) => onChange({ ...input, binding })}
        />
      </div>
      <div className="mt-3">
        <Button size="sm" variant="quiet" onClick={onRemove}>
          <Trash2 aria-hidden />
          Remove input {index + 1}
        </Button>
      </div>
    </Fieldset>
  );
}

// ------------------------------------------------------------ settings for each kind

function RowList<T>({
  items,
  render,
  onChange,
  make,
  addLabel,
  removeLabel,
}: {
  items: readonly T[];
  render: (item: T, index: number, set: (item: T) => void) => React.ReactNode;
  onChange: (items: T[]) => void;
  make: () => T;
  addLabel: string;
  removeLabel: (index: number) => string;
}) {
  return (
    <div className="space-y-2">
      {items.map((item, i) => (
        <div key={i} className="space-y-2 rounded-md border border-line bg-surface p-3">
          {render(item, i, (next) => onChange(items.map((x, n) => (n === i ? next : x))))}
          <Button size="sm" variant="quiet" onClick={() => onChange(removeItem(items, i))}>
            <Trash2 aria-hidden />
            {removeLabel(i)}
          </Button>
        </div>
      ))}
      <Button size="sm" onClick={() => onChange([...items, make()])}>
        <Plus aria-hidden />
        {addLabel}
      </Button>
    </div>
  );
}

type ConfigOf<K extends StepKind> = Extract<Step, { kind: K }>['config'];

function ConfigEditor({
  step,
  path,
  update,
  context,
  later,
}: {
  step: Step;
  path: readonly number[];
  update: Update;
  context: StepContext;
  later: { value: string; label: string }[];
}) {
  const { choices } = context;
  const set = (key: string | (string | number)[], value: unknown) =>
    update(['config', ...(Array.isArray(key) ? key : [key])], value);

  switch (step.kind) {
    case 'read-data': {
      const c = step.config as ConfigOf<'read-data'>;
      return (
        <div className="space-y-3">
          <BindingEditor
            binding={c.source}
            choices={choices}
            readOnly
            onChange={(source) => set('source', source)}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="It gives"
              value={c.as ?? ''}
              options={[{ value: '', label: 'Whatever it reads' }, ...VALUE_KIND_OPTIONS]}
              onChange={(as) => set('as', as || undefined)}
            />
          </div>
          <FormulaField
            label="Keep only rows where"
            hint="Optional. A condition over each row (row.column), such as row.amount > 100."
            value={c.filter ?? ''}
            onChange={(filter) => set('filter', filter || undefined)}
          />
        </div>
      );
    }
    case 'calculate': {
      const c = step.config as ConfigOf<'calculate'>;
      return (
        <div className="space-y-3">
          <FormulaField
            label="Formula"
            required
            value={c.expression}
            onChange={(expression) => set('expression', expression)}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="It gives"
              value={c.outputKind ?? ''}
              options={[{ value: '', label: 'Whatever the formula gives' }, ...VALUE_KIND_OPTIONS]}
              onChange={(kind) => set('outputKind', kind || undefined)}
            />
            <TextField
              label="Unit"
              hint="Optional. The result is an amount in this unit, for example GBP."
              value={c.unit ?? ''}
              onChange={(unit) => set('unit', unit || undefined)}
            />
          </div>
        </div>
      );
    }
    case 'rule': {
      const c = step.config as ConfigOf<'rule'>;
      const hasDefault = 'default' in c;
      return (
        <div className="space-y-3">
          <p className="text-sm text-ink-muted">
            The rules are checked in order. The first whose condition holds gives the result.
          </p>
          <RowList<ConfigOf<'rule'>['rules'][number]>
            items={c.rules}
            onChange={(rules) => set('rules', rules)}
            make={() => ({ when: '', output: '' })}
            addLabel="Add a rule"
            removeLabel={(i) => `Remove rule ${i + 1}`}
            render={(rule, i, setRule) => (
              <>
                <TextField
                  label={`Rule ${i + 1}: name`}
                  value={rule.label ?? ''}
                  onChange={(label) =>
                    setRule({ ...rule, ...(label ? { label } : { label: undefined }) })
                  }
                />
                <FormulaField
                  label={`Rule ${i + 1}: condition`}
                  required
                  value={rule.when}
                  onChange={(when) => setRule({ ...rule, when })}
                />
                <LiteralField
                  label={`Rule ${i + 1}: result`}
                  required
                  value={rule.output}
                  onChange={(output) => setRule({ ...rule, output })}
                />
              </>
            )}
          />
          <Checkbox
            id={`${step.id}-has-default`}
            label="Give a result when no rule holds"
            checked={hasDefault}
            onChange={(e) => set('default', e.target.checked ? '' : undefined)}
          />
          {hasDefault ? (
            <LiteralField
              label="Result when no rule holds"
              value={c.default}
              onChange={(value) => set('default', value)}
            />
          ) : null}
        </div>
      );
    }
    case 'branch': {
      const c = step.config as ConfigOf<'branch'>;
      const targets = [{ value: '', label: 'Choose a later step' }, ...later];
      return (
        <div className="space-y-3">
          <p className="text-sm text-ink-muted">
            The paths are checked in order. The first whose condition holds is taken.
          </p>
          <RowList<ConfigOf<'branch'>['cases'][number]>
            items={c.cases}
            onChange={(cases) => set('cases', cases)}
            make={() => ({ when: '', goto: '' })}
            addLabel="Add a path"
            removeLabel={(i) => `Remove path ${i + 1}`}
            render={(item, i, setCase) => (
              <>
                <TextField
                  label={`Path ${i + 1}: name`}
                  value={item.label ?? ''}
                  onChange={(label) =>
                    setCase({ ...item, ...(label ? { label } : { label: undefined }) })
                  }
                />
                <FormulaField
                  label={`Path ${i + 1}: condition`}
                  required
                  value={item.when}
                  onChange={(when) => setCase({ ...item, when })}
                />
                <SelectField
                  label={`Path ${i + 1}: go to`}
                  required
                  value={item.goto}
                  options={[...targets, { value: 'end', label: 'End the run' }]}
                  onChange={(goto) => setCase({ ...item, goto })}
                />
              </>
            )}
          />
          <SelectField
            label="Otherwise, go to"
            value={c.otherwise}
            options={[...later, { value: 'end', label: 'End the run' }]}
            onChange={(otherwise) => set('otherwise', otherwise)}
          />
        </div>
      );
    }
    case 'ai-task': {
      const c = step.config as ConfigOf<'ai-task'>;
      const inputs = Object.entries(c.inputs);
      return (
        <div className="space-y-3">
          <TextField
            label="Purpose"
            required
            hint="One line on what the AI is asked for, recorded with the call."
            value={c.purpose}
            onChange={(purpose) => set('purpose', purpose)}
          />
          <TextField
            label="Instructions"
            required
            multiline
            value={c.instructions}
            onChange={(instructions) => set('instructions', instructions)}
          />
          <Fieldset id={`${step.id}-ai-inputs`} legend="Values it is given" boxed>
            <RowList
              items={inputs}
              onChange={(rows) => set('inputs', Object.fromEntries(rows))}
              make={() =>
                [uniqueName('value', Object.keys(c.inputs)), { expr: '' }] as [string, Value]
              }
              addLabel="Add a value"
              removeLabel={(i) => `Remove value ${i + 1}`}
              render={([key, value], i, setRow) => (
                <>
                  <TextField
                    label={`Value ${i + 1}: name`}
                    value={key}
                    onChange={(k) => setRow([k, value])}
                  />
                  <ValueField
                    label={`Value ${i + 1}`}
                    value={value}
                    onChange={(v) => setRow([key, v])}
                  />
                </>
              )}
            />
          </Fieldset>
          <Fieldset id={`${step.id}-ai-output`} legend="What it gives back" boxed>
            <RowList
              items={c.output.fields}
              onChange={(fields) => set(['output', 'fields'], fields)}
              make={() =>
                ({
                  key: uniqueName(
                    'field',
                    c.output.fields.map((f) => f.key),
                  ),
                  label: '',
                  kind: 'text',
                }) as FieldDefinition
              }
              addLabel="Add a field"
              removeLabel={(i) => `Remove field ${i + 1}`}
              render={(field, i, setField) => (
                <div className="grid gap-3 sm:grid-cols-3">
                  <TextField
                    label={`Field ${i + 1}: name`}
                    value={field.label}
                    onChange={(label) => setField({ ...field, label })}
                  />
                  <TextField
                    label={`Field ${i + 1}: name in formulas`}
                    value={field.key}
                    onChange={(key) => setField({ ...field, key })}
                  />
                  <SelectField
                    label={`Field ${i + 1}: kind`}
                    value={field.kind}
                    options={[
                      { value: 'text', label: 'Text' },
                      { value: 'number', label: 'Number' },
                      { value: 'boolean', label: 'Yes or no' },
                      { value: 'date', label: 'Date' },
                    ]}
                    onChange={(kind) =>
                      setField({ key: field.key, label: field.label, kind } as FieldDefinition)
                    }
                  />
                </div>
              )}
            />
          </Fieldset>
          <Checkbox
            id={`${step.id}-citations`}
            label="It must cite the sources it used"
            checked={c.requireCitations === true}
            onChange={(e) => set('requireCitations', e.target.checked || undefined)}
          />
        </div>
      );
    }
    case 'approval': {
      const c = step.config as ConfigOf<'approval'>;
      const coverable = coverableSteps(context.spec, path);
      const covers = c.covers ?? [];
      return (
        <div className="space-y-3">
          <RecipientsField
            legend="Who approves"
            required
            hint="Anyone holding a role ticked, or a person ticked, may decide."
            value={c.approvers}
            people={choices.people}
            onChange={(approvers) => set('approvers', approvers)}
          />
          <TextField
            label="Message to the approvers"
            required
            multiline
            value={c.message}
            onChange={(message) => set('message', message)}
          />
          <TextField
            label="Hours to decide"
            hint="Optional, up to 720 (30 days). Without a decision in time, it counts as rejected."
            value={c.timeoutHours === undefined ? '' : String(c.timeoutHours)}
            onChange={(text) => {
              const n = Number(text);
              set('timeoutHours', text.trim() === '' ? undefined : Number.isInteger(n) ? n : text);
            }}
          />
          <Fieldset
            id={`${step.id}-covers`}
            legend="Steps it approves"
            hint="A step with effects outside Playbook needs an approval before it that lists it here."
            boxed
          >
            {coverable.length === 0 ? (
              <p className="text-sm text-ink-muted">There are no later steps yet.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {coverable.map((s) => (
                  <Checkbox
                    key={s.id}
                    id={`${step.id}-covers-${s.id}`}
                    label={`${s.label} (${stepKindLabel(s.kind)})`}
                    checked={covers.includes(s.id)}
                    onChange={(e) =>
                      set(
                        'covers',
                        e.target.checked
                          ? [...covers.filter((x) => x !== s.id), s.id]
                          : covers.filter((x) => x !== s.id),
                      )
                    }
                  />
                ))}
              </div>
            )}
          </Fieldset>
        </div>
      );
    }
    case 'report': {
      const c = step.config as ConfigOf<'report'>;
      return (
        <div className="space-y-3">
          <TextField
            label="Report title"
            required
            value={c.title}
            onChange={(title) => set('title', title)}
          />
          <RowList
            items={c.sections}
            onChange={(sections) => set('sections', sections)}
            make={() => ({ heading: '', body: '' })}
            addLabel="Add a section"
            removeLabel={(i) => `Remove section ${i + 1}`}
            render={(section, i, setSection) => (
              <>
                <TextField
                  label={`Section ${i + 1}: heading`}
                  required
                  value={section.heading}
                  onChange={(heading) => setSection({ ...section, heading })}
                />
                <ValueField
                  label={`Section ${i + 1}: text`}
                  multiline
                  required
                  value={section.body as Value}
                  onChange={(body) => setSection({ ...section, body })}
                />
              </>
            )}
          />
          <RecipientsField
            legend="Share it with"
            hint="Optional. They are told when it is saved."
            value={c.shareWith}
            people={choices.people}
            onChange={(shareWith) => set('shareWith', shareWith)}
          />
        </div>
      );
    }
    case 'notify': {
      const c = step.config as ConfigOf<'notify'>;
      return (
        <div className="space-y-3">
          <RecipientsField
            legend="Who is told"
            required
            value={c.recipients}
            people={choices.people}
            onChange={(recipients) => set('recipients', recipients)}
          />
          <ValueField
            label="Message"
            required
            multiline
            value={c.message}
            onChange={(message) => set('message', message)}
          />
        </div>
      );
    }
    case 'email': {
      const c = step.config as ConfigOf<'email'>;
      const addresses = c.to.addresses;
      const formula = !!addresses && !Array.isArray(addresses);
      const { addresses: _omit, ...members } = c.to;
      void _omit;
      return (
        <div className="space-y-3">
          <RecipientsField
            legend="Members it goes to"
            value={members}
            people={choices.people}
            onChange={(to) => set('to', { ...to, ...(addresses ? { addresses } : {}) })}
          />
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <TextField
              label="Outside addresses"
              hint="Optional. Email outside the organisation needs an approval before this step."
              multiline
              value={formula ? addresses.expr : (addresses ?? []).join(', ')}
              onChange={(text) => {
                const list = formula ? { expr: text } : listFromText(text);
                const empty = Array.isArray(list) ? list.length === 0 : false;
                set('to', { ...members, ...(empty ? {} : { addresses: list }) });
              }}
            />
            <SelectField
              label="Outside addresses are"
              value={formula ? 'formula' : 'list'}
              options={[
                { value: 'list', label: 'Written here' },
                { value: 'formula', label: 'Worked out with a formula' },
              ]}
              onChange={(mode) =>
                set('to', {
                  ...members,
                  ...(mode === 'formula' ? { addresses: { expr: '' } } : {}),
                })
              }
            />
          </div>
          <ValueField
            label="Subject"
            required
            value={c.subject}
            onChange={(subject) => set('subject', subject)}
          />
          <ValueField
            label="Email text"
            required
            multiline
            value={c.body}
            onChange={(body) => set('body', body)}
          />
        </div>
      );
    }
    case 'connector-tool': {
      const c = step.config as ConfigOf<'connector-tool'>;
      const connection = choices.connections.find((x) => x.id === c.connectionId);
      const tool = connection?.tools.find((t) => t.id === c.toolId);
      return (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              label="Connected app"
              required
              value={c.connectionId}
              options={[
                {
                  value: '',
                  label: choices.connections.length ? 'Choose an app' : 'No apps connected',
                },
                ...choices.connections.map((x) => ({ value: x.id, label: x.name })),
              ]}
              onChange={(connectionId) =>
                update(['config'], { connectionId, toolId: '', input: {} })
              }
            />
            <SelectField
              label="Tool"
              required
              value={c.toolId}
              hint={tool?.description}
              options={[
                { value: '', label: 'Choose a tool' },
                ...(connection?.tools ?? []).map((t) => ({ value: t.id, label: t.name })),
              ]}
              onChange={(toolId) => update(['config'], { ...c, toolId, input: {} })}
            />
          </div>
          {tool?.fields.map((field) => (
            <ValueField
              key={field.key}
              label={field.label}
              required={field.required}
              value={c.input[field.key]}
              onChange={(value) => set(['input', field.key], value)}
            />
          ))}
          {connection && connection.tools.length === 0 ? (
            <p className="text-sm text-ink-muted">
              Automations may not use any of this app&apos;s tools yet. An owner or admin chooses
              them on the connected app&apos;s screen.
            </p>
          ) : null}
        </div>
      );
    }
    case 'for-each': {
      const c = step.config as ConfigOf<'for-each'>;
      return (
        <div className="space-y-3">
          <FormulaField
            label="Items"
            required
            hint="A formula giving the list to go through, such as steps.invoices.output."
            value={c.items}
            onChange={(items) => set('items', items)}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="At most this many items"
              required
              value={String(c.maxItems)}
              onChange={(text) => {
                const n = Number(text);
                set('maxItems', Number.isInteger(n) && text.trim() !== '' ? n : text);
              }}
            />
            <TextField
              label="Each item is called"
              hint="How the steps below are explained. Their formulas use item."
              required
              value={c.as}
              onChange={(as) => set('as', as)}
            />
          </div>
          <StepList
            steps={c.steps}
            parentPath={[path[0]!]}
            context={context}
            onChange={(steps) => set('steps', steps)}
          />
        </div>
      );
    }
  }
}

// ------------------------------------------------------------ one step

function StepCard({
  step,
  index,
  number,
  parentPath,
  siblings,
  context,
  onChange,
  onMove,
  onRemove,
}: {
  step: Step;
  index: number;
  number: string;
  parentPath: readonly number[];
  siblings: readonly Step[];
  context: StepContext;
  onChange: (step: Step) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const path = [...parentPath, index];
  const pointer =
    parentPath.length === 0 ? `/steps/${index}` : `/steps/${parentPath[0]}/config/steps/${index}`;
  const update: Update = (p, value) => onChange(setAt(step, p, value));
  const prefix = parentPath.length ? `${parentPath[0]! + 1}.` : '';
  const later = laterSteps(siblings, index).map((s, n) =>
    stepOption(s, `Step ${prefix}${index + n + 2}`),
  );
  const issues = issuesForStep(context.error, step.id, pointer);
  const onError = step.onError ?? {};
  const then = onError.then;
  const thenValue =
    !then || then === 'fail' ? 'fail' : then === 'continue' ? 'continue' : then.goto;
  const setOnError = (next: OnError) => {
    const tidy: OnError = {};
    if (next.retry) tidy.retry = next.retry;
    if (next.then && next.then !== 'fail') tidy.then = next.then;
    update(['onError'], Object.keys(tidy).length ? tidy : undefined);
  };
  return (
    <li>
      <Fieldset
        id={id}
        legend={`Step ${number}: ${stepKindLabel(step.kind)}`}
        boxed
        className="bg-surface"
      >
        <p className="text-sm text-ink-muted">{STEP_KIND_HINTS[step.kind]}</p>
        <FieldIssues id={`${id}-step`} issues={issues} />
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <TextField
            label="Name"
            required
            value={step.label}
            onChange={(label) => update(['label'], label)}
          />
          <TextField
            label="Name in formulas"
            required
            hint={`Later steps use its result as steps.${step.id}.output.`}
            value={step.id}
            onChange={(value) => update(['id'], value)}
          />
        </div>
        <TextField
          label="In your words"
          hint="Optional. A note on why this step is here, shown with its explanation."
          multiline
          className="mt-3"
          value={step.explanation ?? ''}
          onChange={(explanation) => update(['explanation'], explanation || undefined)}
        />
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <ConfigEditor step={step} path={path} update={update} context={context} later={later} />
        </div>
        <div className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-3">
          {step.kind !== 'branch' ? (
            <SelectField
              label="Then"
              value={step.next ?? ''}
              options={[
                { value: '', label: 'Go on to the next step' },
                ...later.map((o) => ({ ...o, label: `Go to ${o.label}` })),
                { value: 'end', label: parentPath.length ? 'End this item' : 'End the run' },
              ]}
              onChange={(next) => update(['next'], next || undefined)}
            />
          ) : null}
          <SelectField
            label="Attempts before it gives up"
            value={String(onError.retry?.maxAttempts ?? 1)}
            options={[1, 2, 3, 4, 5].map((n) => ({
              value: String(n),
              label: n === 1 ? '1 (no second try)' : String(n),
            }))}
            onChange={(n) =>
              setOnError({
                ...onError,
                retry: n === '1' ? undefined : { ...(onError.retry ?? {}), maxAttempts: Number(n) },
              })
            }
          />
          <SelectField
            label="If it fails"
            value={thenValue}
            options={[
              { value: 'fail', label: 'Stop the run' },
              { value: 'continue', label: 'Carry on with the next step' },
              ...later.map((o) => ({ ...o, label: `Go to ${o.label}` })),
            ]}
            onChange={(value) =>
              setOnError({
                ...onError,
                then: value === 'fail' || value === 'continue' ? value : { goto: value },
              })
            }
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="quiet"
            disabled={index === 0}
            onClick={() => onMove(index - 1)}
          >
            <ArrowUp aria-hidden />
            Move step {number} up
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={index === siblings.length - 1}
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown aria-hidden />
            Move step {number} down
          </Button>
          <Button size="sm" variant="quiet" onClick={onRemove}>
            <Trash2 aria-hidden />
            Remove step {number}
          </Button>
        </div>
      </Fieldset>
    </li>
  );
}

function StepList({
  steps,
  parentPath,
  context,
  onChange,
}: {
  steps: Step[];
  parentPath: readonly number[];
  context: StepContext;
  onChange: (steps: Step[]) => void;
}) {
  const id = useId();
  const inside = parentPath.length > 0;
  const kinds = STEP_KIND_ORDER.filter((k) => !inside || k !== 'for-each');
  const [kind, setKind] = useState<StepKind>('calculate');
  const prefix = inside ? `${parentPath[0]! + 1}.` : '';
  const listLabel = inside ? `Steps for each item of step ${parentPath[0]! + 1}` : 'Steps';
  return (
    <div className="space-y-3">
      {steps.length === 0 ? (
        <p className="text-sm text-ink-muted">
          {inside ? 'No steps for each item yet.' : 'No steps yet. Add the first one below.'}
        </p>
      ) : (
        <ol className="space-y-3" aria-label={listLabel}>
          {steps.map((step, i) => (
            <StepCard
              key={`${i}-${step.kind}`}
              step={step}
              index={i}
              number={`${prefix}${i + 1}`}
              parentPath={parentPath}
              siblings={steps}
              context={context}
              onChange={(next) => onChange(steps.map((s, n) => (n === i ? next : s)))}
              onMove={(to) => onChange(moveItem(steps, i, to))}
              onRemove={() => onChange(removeItem(steps, i))}
            />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field id={`${id}-kind`} label={inside ? 'Kind of step for each item' : 'Kind of step'}>
          <Select
            id={`${id}-kind`}
            value={kind}
            onChange={(e) => setKind(e.target.value as StepKind)}
            className="w-56"
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {stepKindLabel(k)}
              </option>
            ))}
          </Select>
        </Field>
        <Button onClick={() => onChange([...steps, newStep(kind, allStepIds(context.spec.steps))])}>
          <Plus aria-hidden />
          {inside ? 'Add a step for each item' : 'Add the step'}
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ the editor

export interface AutomationEditorProps {
  /** The automation being edited; absent for a new one. */
  automationId?: string;
  /** Its name, fixed once it exists. */
  name?: string;
  spec: AutomationSpec;
  choices: EditorChoices;
  cancelHref: string;
}

/** Builds or changes an automation's workflow with forms, and saves it as a new version. */
export function AutomationEditor({
  automationId,
  name: savedName,
  spec: initial,
  choices,
  cancelHref,
}: AutomationEditorProps) {
  const id = useId();
  const [spec, setSpec] = useState<AutomationSpec>(initial);
  const [name, setName] = useState(savedName ?? initial.name);
  const [description, setDescription] = useState(initial.description ?? '');
  const [home, setHome] = useState(
    choices.homes.find((h) => h.kind === 'brain')?.id ?? (choices.hasBrain ? '' : 'brain'),
  );
  const { state, pending, formProps } = useFormAction(saveAutomationAction);
  const error = state.error;
  const context: StepContext = { spec, choices, error };
  const homeOptions = [
    ...(choices.hasBrain ? [] : [{ value: 'brain', label: 'Company Brain (started now)' }]),
    ...choices.homes.map((h) => ({
      value: h.id,
      label: h.kind === 'brain' ? 'Company Brain' : h.name,
    })),
  ];
  const saved = tidySpec({ ...spec, ...(description.trim() ? { description } : {}) }, name);
  if (!description.trim()) delete saved.description;
  return (
    <form {...formProps} className="space-y-6" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="sr-only">
        {automationId ? 'Change the workflow' : 'Build a new automation'}
      </h2>
      {automationId ? <input type="hidden" name="automationId" value={automationId} /> : null}
      <input type="hidden" name="spec" value={JSON.stringify(saved)} />
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="home" value={home} />
      <input type="hidden" name="description" value={description} />
      {automationId ? null : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Automation name"
              required
              value={name}
              issues={issuesUnder(error, '/name')}
              onChange={setName}
            />
            <SelectField
              label="Keep it in"
              hint="A private repository of your organisation, or the Company Brain. Each change is a new version there."
              value={home}
              options={[{ value: '', label: 'Choose where' }, ...homeOptions]}
              onChange={setHome}
            />
          </div>
          <TextField
            label="What it is for"
            multiline
            value={description}
            onChange={setDescription}
          />
        </>
      )}
      <TriggerEditor
        trigger={spec.trigger}
        choices={choices}
        issues={issuesUnder(error, '/trigger')}
        onChange={(trigger) => setSpec({ ...spec, trigger })}
      />
      <InputsEditor
        inputs={spec.inputs}
        choices={choices}
        error={error}
        onChange={(inputs) => setSpec({ ...spec, inputs })}
      />
      <section className="space-y-3" aria-labelledby={`${id}-steps`}>
        <div>
          <h3 id={`${id}-steps`} className="text-base font-semibold text-ink">
            Steps
          </h3>
          <p className="text-sm text-ink-muted">
            Run in order from the top. Only these steps run: an automation never runs anything else.
          </p>
        </div>
        <StepList
          steps={spec.steps}
          parentPath={[]}
          context={context}
          onChange={(steps) => setSpec({ ...spec, steps })}
        />
      </section>
      <RecipientsField
        legend="If a run fails, also tell"
        hint="The person who built it is always told."
        value={spec.onFailure?.notify}
        people={choices.people}
        onChange={(notify) => setSpec({ ...spec, onFailure: { notify } })}
      />
      {error ? <ErrorMessage error={error} /> : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button type="submit" variant="primary" disabled={pending}>
          {automationId ? 'Save the workflow' : 'Save the automation'}
        </Button>
        <a href={cancelHref} className="text-sm text-ink-muted underline underline-offset-2">
          Cancel
        </a>
        <p className="text-sm text-ink-muted">
          {automationId
            ? 'Saving a change makes a new version. A tested or approved automation then needs a test run and approval again.'
            : 'It is saved as a draft. It cannot run until it has been tested and approved.'}
        </p>
      </div>
    </form>
  );
}
