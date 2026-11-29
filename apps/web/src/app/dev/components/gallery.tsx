'use client';

import { useState, type ReactNode } from 'react';
import {
  BASES,
  STATUS_LABELS,
  type Actor,
  type EntryTypeDefinition,
  type IndustryList,
  type ReferenceValue,
  type UnitsRegistry,
} from '@playbook/contracts';
import {
  AiBadge,
  BasisBadge,
  Button,
  Checkbox,
  DataTable,
  Dialog,
  DialogClose,
  EmptyState,
  EntryView,
  ErrorMessage,
  ErrorState,
  Field,
  Fieldset,
  Input,
  LoadingState,
  NeedsApprovalAgainBadge,
  Panel,
  RadioGroup,
  SchemaForm,
  Section,
  Select,
  SidePanel,
  StatusBadge,
  Textarea,
  Timeline,
  VisibilityBadge,
  useToast,
  type StatusKind,
  type Visibility,
} from '../../../ui';
import {
  DEMO_AUTHORSHIP,
  DEMO_PEOPLE,
  DEMO_REFERENCE_TITLES,
  DEMO_SOURCES,
  DEMO_TABLE_ROWS,
  EVERY_KIND_ERROR,
  EVERY_KIND_TYPE,
  EVERY_KIND_VALUE,
} from './demo-data';

/** A base type's valid examples, as loaded on the server. */
export interface GalleryExamples {
  typeId: string;
  valid: Record<string, unknown>[];
}

export interface GalleryProps {
  baseTypes: EntryTypeDefinition[];
  examples: GalleryExamples[];
  units: UnitsRegistry;
  industries: IndustryList;
}

function Demo({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Section title={title}>
      <Panel>{children}</Panel>
    </Section>
  );
}

const actorName = (actor: Actor) => DEMO_PEOPLE[actor.id] ?? 'Someone';
const referenceLabel = (value: ReferenceValue) => DEMO_REFERENCE_TITLES[value.entryId];

const STATUS_KINDS = Object.keys({
  automation: 1,
  run: 1,
  changeRequest: 1,
  connection: 1,
  connector: 1,
} satisfies Record<StatusKind, 1>) as StatusKind[];

function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => toast({ title: 'Draft saved', tone: 'success' })}>
        Show notification
      </Button>
      <Button
        onClick={() =>
          toast({
            title: 'Could not save',
            description: 'Someone else changed this while you were working.',
            tone: 'error',
          })
        }
      >
        Show problem notification
      </Button>
    </div>
  );
}

function ControlsDemo() {
  const [period, setPeriod] = useState<string | undefined>('quarter');
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <Field id="demo-name" label="Repository name" hint="Shown in the library." required>
        <Input id="demo-name" aria-describedby="demo-name-hint" defaultValue="Working capital" />
      </Field>
      <Field
        id="demo-owner"
        label="Owner"
        issues={['This is required.']}
        hint="The person responsible."
      >
        <Input id="demo-owner" aria-describedby="demo-owner-hint demo-owner-issues" invalid />
      </Field>
      <Field id="demo-function" label="Business function">
        <Select id="demo-function" defaultValue="finance">
          <option value="finance">Finance</option>
          <option value="operations">Operations</option>
          <option value="sales">Sales</option>
        </Select>
      </Field>
      <Field id="demo-notes" label="Notes">
        <Textarea id="demo-notes" rows={2} defaultValue="Review with the operating partner." />
      </Field>
      <Fieldset id="demo-period" legend="Reporting period">
        <RadioGroup
          name="demo-period"
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'month', label: 'Monthly' },
            { value: 'quarter', label: 'Quarterly' },
            { value: 'year', label: 'Yearly' },
          ]}
        />
      </Fieldset>
      <div className="space-y-2">
        <Checkbox id="demo-contributions" label="Accept contributions" defaultChecked />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary">Publish release</Button>
          <Button>Save draft</Button>
          <Button variant="quiet">Cancel</Button>
          <Button variant="danger">Delete</Button>
          <Button disabled>Not available</Button>
        </div>
      </div>
    </div>
  );
}

function EveryKindFormDemo({ units, industries }: Pick<GalleryProps, 'units' | 'industries'>) {
  const [showProblems, setShowProblems] = useState(false);
  const [submitted, setSubmitted] = useState<Record<string, unknown> | null>(null);
  return (
    <div className="space-y-4">
      <Checkbox
        id="demo-show-problems"
        label="Show problems from a failed save"
        checked={showProblems}
        onChange={(e) => setShowProblems(e.target.checked)}
      />
      <SchemaForm
        type={EVERY_KIND_TYPE}
        units={units}
        industries={industries}
        defaultValue={EVERY_KIND_VALUE}
        error={showProblems ? EVERY_KIND_ERROR : null}
        labels={{ reference: referenceLabel }}
        pickers={{
          reference: async () => ({ entryId: '00000000-0000-4000-8000-000000000003' }),
          dataSource: async () => ({
            kind: 'dataset-column',
            datasetId: '00000000-0000-4000-8000-000000000004',
            column: 'Spend',
          }),
          file: async () => ({
            fileId: '00000000-0000-4000-8000-000000000009',
            name: 'Board pack.pdf',
            mediaType: 'application/pdf',
          }),
        }}
        onSubmit={(value) => setSubmitted(value)}
      />
      {submitted ? (
        <div>
          <p className="text-sm font-medium text-ink-muted">Saved value</p>
          <pre
            className="max-h-64 overflow-auto rounded-md bg-surface-muted p-3 text-xs"
            data-user-content=""
          >
            {JSON.stringify(submitted, null, 2)}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

function BaseTypeFormDemo({ baseTypes, examples, units, industries }: GalleryProps) {
  const [typeId, setTypeId] = useState(baseTypes[0]?.id ?? '');
  const type = baseTypes.find((t) => t.id === typeId);
  const example = examples.find((e) => e.typeId === typeId)?.valid[0] ?? {};
  return (
    <div className="space-y-4">
      <Field id="demo-base-type" label="Kind of entry">
        <Select id="demo-base-type" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          {baseTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </Select>
      </Field>
      {type ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <SchemaForm
            key={type.id}
            type={type}
            units={units}
            industries={industries}
            defaultValue={example}
            submitLabel="Check"
            onSubmit={() => undefined}
          />
          <EntryView
            type={type}
            data={example}
            units={units}
            industries={industries}
            basis={type.sharingClass === 'company-private' ? 'assumption' : 'expert-knowledge'}
            ai="none"
          />
        </div>
      ) : null}
    </div>
  );
}

/** Every design system component with demonstration data, for review and the browser test. */
export function Gallery(props: GalleryProps) {
  const { units, industries } = props;
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <div className="space-y-8">
      <Demo title="Badges">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {BASES.map((basis) => (
              <BasisBadge key={basis} basis={basis} />
            ))}
            <AiBadge ai="ai-proposed" />
            <AiBadge ai="ai-proposed-edited" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(Object.keys(STATUS_LABELS.visibility) as Visibility[]).map((v) => (
              <VisibilityBadge key={v} visibility={v} />
            ))}
          </div>
          {STATUS_KINDS.map((kind) => (
            <div key={kind} className="flex flex-wrap items-center gap-2">
              {Object.keys(STATUS_LABELS[kind]).map((status) => (
                <StatusBadge key={status} kind={kind} status={status as never} />
              ))}
              {kind === 'automation' ? <NeedsApprovalAgainBadge /> : null}
            </div>
          ))}
        </div>
      </Demo>

      <Demo title="Form controls">
        <ControlsDemo />
      </Demo>

      <Demo title="Table">
        <div className="space-y-4">
          <DataTable
            caption="Repositories you manage"
            rows={DEMO_TABLE_ROWS}
            rowKey={(r) => r.id}
            columns={[
              { key: 'name', header: 'Name', cell: (r) => r.name },
              { key: 'owner', header: 'Owner', cell: (r) => r.owner },
              {
                key: 'visibility',
                header: 'Who can see it',
                cell: (r) => <VisibilityBadge visibility={r.visibility} />,
              },
              { key: 'entries', header: 'Entries', cell: (r) => r.entries, align: 'right' },
            ]}
          />
          <DataTable
            caption="Releases"
            rows={[]}
            rowKey={() => ''}
            columns={[{ key: 'name', header: 'Name', cell: () => null }]}
            empty={
              <EmptyState
                title="No releases yet"
                explanation="A numbered version you publish for others to use, with notes on what changed."
              />
            }
          />
        </div>
      </Demo>

      <Demo title="Dialog, side panel and notifications">
        <div className="flex flex-wrap gap-2">
          <Dialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            trigger={<Button>Open dialog</Button>}
            title="Publish a release"
            description="Everyone who can see this repository will be able to use this release."
            footer={
              <>
                <DialogClose>
                  <Button variant="quiet">Cancel</Button>
                </DialogClose>
                <Button variant="primary" onClick={() => setDialogOpen(false)}>
                  Publish
                </Button>
              </>
            }
          >
            <Field id="demo-release-notes" label="What changed">
              <Textarea id="demo-release-notes" rows={3} />
            </Field>
          </Dialog>
          <SidePanel
            trigger={<Button>Open side panel</Button>}
            title="Sources"
            description="Where this entry comes from."
          >
            <EntryView
              type={EVERY_KIND_TYPE}
              data={{ name: 'Supplier concentration', headcount: 42 }}
              units={units}
              industries={industries}
              sources={DEMO_SOURCES}
              basis="verified-fact"
            />
          </SidePanel>
          <ToastDemo />
        </div>
      </Demo>

      <Demo title="Timeline">
        <Timeline
          label="History"
          items={[
            {
              id: '1',
              title: 'Release 2.0 published',
              at: '2026-11-18T16:40:00Z',
              actor: 'Priya Shah',
              tone: 'positive',
              description: 'Adds a section on supplier payment terms.',
            },
            {
              id: '2',
              title: 'Change request accepted',
              at: '2026-11-12T09:05:00Z',
              actor: 'Tom Okafor',
              tone: 'accent',
              meta: <StatusBadge kind="changeRequest" status="merged" />,
            },
            {
              id: '3',
              title: 'Repository created',
              at: '2026-10-02T10:15:00Z',
              actor: 'Priya Shah',
            },
          ]}
        />
      </Demo>

      <Demo title="Empty, loading and error states">
        <div className="grid gap-4 md:grid-cols-2">
          <EmptyState
            title="No automations yet"
            explanation="A workflow built from your adapted knowledge. It runs only after approval."
            action={<Button variant="primary">Create automation</Button>}
          />
          <Panel>
            <LoadingState label="Loading versions" rows={4} />
          </Panel>
          <ErrorState
            title="This repository could not be opened"
            error={{ code: 'NOT_FOUND', message: 'We could not find that.' }}
          />
          <div className="space-y-3">
            <ErrorMessage
              error={{
                code: 'CONFLICT_STALE',
                message:
                  'Someone else changed this while you were working. Reload to see their changes.',
              }}
              action={<Button size="sm">Reload</Button>}
            />
            <ErrorMessage
              error={{
                code: 'AI_NOT_CONNECTED',
                message: 'AI is not connected yet. You can continue without it.',
              }}
            />
          </div>
        </div>
      </Demo>

      <Demo title="Form for every field kind">
        <EveryKindFormDemo units={units} industries={industries} />
      </Demo>

      <Demo title="Entry with its author and sources">
        <EntryView
          type={EVERY_KIND_TYPE}
          data={EVERY_KIND_VALUE}
          units={units}
          industries={industries}
          authorship={DEMO_AUTHORSHIP}
          actorName={actorName}
          basis="verified-fact"
          ai="ai-proposed-edited"
          sources={DEMO_SOURCES}
          referenceLabel={referenceLabel}
          referenceHref={(v) => `#entry-${v.entryId}`}
        />
      </Demo>

      <Demo title="Forms for the base kinds of entry">
        <BaseTypeFormDemo {...props} />
      </Demo>
    </div>
  );
}
