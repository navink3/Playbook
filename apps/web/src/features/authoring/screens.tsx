/**
 * The capture screens, as server components inside the repository frame (second-level headings,
 * no breadcrumbs): the guided interview (/repositories/[id]/capture) and the review of what was
 * captured (/repositories/[id]/capture/[sessionId]). Route files only render these.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { FileText, MessageSquareText, Sparkles } from 'lucide-react';
import { ERROR_CODES, type EntryTypeDefinition } from '@playbook/contracts';
import {
  UNCITED_LABEL,
  appDatabase,
  getProposal,
  listCaptureSessions,
  listProposals,
  type CaptureSession,
  type Proposal,
  type ProposedItem,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  EmptyState,
  EntryView,
  Panel,
  Section,
  SourceItem,
  formatDateTime,
} from '../../ui';
import { Confirmation, param } from '../repository/screens';
import { catalogue, entryType, type Catalogue } from '../repository/server';
import {
  AcceptCitedForm,
  AnswerForm,
  DraftForm,
  ExtractForm,
  MaterialForm,
  StartCaptureForm,
} from './forms';
import { ItemDecision, ManualEntryForm } from './review-forms';
import { aiConnected, canCapture, captureContext, capturePaths, sessionFor } from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const INTRO =
  'Answer a few questions about how you work and add documents you already have. Your answers and documents stay private to your organisation. Nothing is added to the repository until you accept it.';

const DECISION_LABELS: Record<string, { label: string; tone: 'neutral' | 'positive' | 'caution' }> =
  {
    pending: { label: 'Waiting for your decision', tone: 'neutral' },
    accepted: { label: 'Accepted', tone: 'positive' },
    edited: { label: 'Accepted with your changes', tone: 'positive' },
    rejected: { label: 'Rejected', tone: 'caution' },
  };

const TEXT_STATUS: Record<string, string> = {
  ready: 'Text read',
  pending: 'Reading the text',
  failed: 'The text could not be read',
  none: 'No text',
};

function typeLabels(types: readonly EntryTypeDefinition[], ids: readonly string[]): string {
  return ids.map((id) => entryType(types, id)?.label ?? id).join(', ');
}

function NotAllowed() {
  return (
    <Panel>
      <p className="text-base text-ink">
        You can read this repository, but capturing expertise into it needs an editor&apos;s role in
        your organisation.
      </p>
    </Panel>
  );
}

// ------------------------------------------------------------ the interview

export async function CaptureScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const context = await captureContext(id);
  const sessionId = param(await searchParams, 'session');
  if (sessionId) return <InterviewView id={id} sessionId={sessionId} />;
  const allowed = canCapture(context);
  const person = context.actor.kind === 'agent' ? context.actor.onBehalfOf : context.actor.id;
  const sessions = (
    await listCaptureSessions(appDatabase(), context.actor, { repositoryId: context.repository.id })
  ).filter((s) => s.createdBy === person);
  return (
    <Section
      title="Capture your expertise"
      description={INTRO}
      actions={
        allowed && sessions.length > 0 ? (
          <StartCaptureForm repositoryId={context.repository.id} label="Start a new interview" />
        ) : null
      }
    >
      {!allowed ? (
        <NotAllowed />
      ) : sessions.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText />}
          title="Turn your experience into this playbook"
          explanation="Seven questions cover the problem you solve, your method, what you need to know, your decisions, where it works, the steps and what could run automatically. Answer as many as you like, in your own words."
          action={<StartCaptureForm repositoryId={context.repository.id} />}
        />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <Link
                  href={capturePaths.interview(context.repository.id, s.id)}
                  className="font-medium text-accent"
                >
                  Interview started {formatDateTime(s.createdAt)}
                </Link>
                <p className="text-sm text-ink-muted">
                  {s.answerCount} {s.answerCount === 1 ? 'answer' : 'answers'}, {s.materialCount}{' '}
                  {s.materialCount === 1 ? 'document' : 'documents'}. Last changed{' '}
                  {formatDateTime(s.updatedAt)}.
                </p>
              </div>
              <ButtonLink href={capturePaths.review(context.repository.id, s.id)} size="sm">
                Review what was captured
              </ButtonLink>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

async function InterviewView({ id, sessionId }: { id: string; sessionId: string }) {
  const context = await captureContext(id);
  const session = await sessionFor(context, sessionId);
  const { types } = await catalogue(context.actor);
  const repositoryId = context.repository.id;
  const interviewer =
    canCapture(context) &&
    session.createdBy ===
      (context.actor.kind === 'agent' ? context.actor.onBehalfOf : context.actor.id);
  const connected = await aiConnected();
  const answered = session.answers.length > 0 || session.materials.length > 0;
  return (
    <div className="space-y-6">
      <Section
        title="Capture your expertise"
        description={INTRO}
        actions={
          <ButtonLink href={capturePaths.capture(repositoryId)} variant="quiet" size="sm">
            All interviews
          </ButtonLink>
        }
      >
        <ol className="space-y-4" aria-label="Interview questions">
          {session.questions.map((question, n) => {
            const answers = session.answers.filter((a) => a.questionKey === question.key);
            const headingId = `question-${question.key}`;
            return (
              <li key={question.key}>
                <Panel className="space-y-3">
                  <section aria-labelledby={headingId} className="space-y-3">
                    <div className="space-y-1">
                      <h3 id={headingId} className="text-base font-semibold text-ink">
                        {n + 1}. {question.question}
                      </h3>
                      <p className="text-sm text-ink-muted">{question.help}</p>
                      {question.typeIds.length > 0 ? (
                        <p className="text-sm text-ink-subtle">
                          Becomes: {typeLabels(types, question.typeIds)}
                        </p>
                      ) : null}
                    </div>
                    {answers.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-sm font-medium text-ink">
                          {answers.length === 1 ? 'Your answer' : 'Your answers'}
                        </p>
                        {answers.map((a) => (
                          <blockquote
                            key={a.id}
                            className="border-l-2 border-line-strong pl-3 text-base whitespace-pre-wrap text-ink"
                            data-user-content
                          >
                            {a.answer}
                          </blockquote>
                        ))}
                      </div>
                    ) : null}
                    {interviewer ? (
                      <AnswerForm
                        repositoryId={repositoryId}
                        sessionId={session.id}
                        questionKey={question.key}
                        label={question.question}
                        answered={answers.length > 0}
                      />
                    ) : answers.length === 0 ? (
                      <p className="text-sm text-ink-muted">Not answered yet.</p>
                    ) : null}
                  </section>
                </Panel>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section
        title="Documents"
        description="Documents you already have are read alongside your answers. They stay private to your organisation."
      >
        <Panel className="space-y-4">
          {session.materials.length > 0 ? (
            <ul className="space-y-2" aria-label="Documents added">
              {session.materials.map((m) => (
                <li key={m.id} className="flex items-center gap-2 text-base">
                  <FileText aria-hidden className="size-4 text-ink-subtle" />
                  <span data-user-content>{m.name}</span>
                  <Badge tone={m.textStatus === 'ready' ? 'positive' : 'caution'}>
                    {TEXT_STATUS[m.textStatus] ?? m.textStatus}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-base text-ink-muted">No documents yet.</p>
          )}
          {interviewer ? <MaterialForm repositoryId={repositoryId} sessionId={session.id} /> : null}
        </Panel>
      </Section>

      <Section title="Turn it into entries">
        <Panel className="space-y-3">
          {!answered ? (
            <p className="text-base text-ink-muted">
              Answer at least one question or add a document first.
            </p>
          ) : connected && interviewer ? (
            <>
              <p className="text-base text-ink">
                AI organises your answers and documents into proposed entries. Each one shows the
                words of yours it comes from, and you accept, edit or reject every one.
              </p>
              <div className="flex flex-wrap items-start gap-3">
                <ExtractForm repositoryId={repositoryId} sessionId={session.id} />
                <ButtonLink href={capturePaths.review(repositoryId, session.id)}>
                  Write the entries yourself
                </ButtonLink>
              </div>
            </>
          ) : (
            <>
              {!connected ? (
                <p role="note" className="text-base text-ink">
                  {ERROR_CODES.AI_NOT_CONNECTED.message} Your answers are shown beside empty entries
                  for you to fill in.
                </p>
              ) : null}
              <ButtonLink href={capturePaths.review(repositoryId, session.id)} variant="primary">
                {interviewer ? 'Write the entries yourself' : 'Review what was captured'}
              </ButtonLink>
            </>
          )}
        </Panel>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------ the review

function ItemCard({
  item,
  type,
  catalogue: cat,
  decide,
}: {
  item: ProposedItem;
  type: EntryTypeDefinition | undefined;
  catalogue: Catalogue;
  decide: ReactNode;
}) {
  const decision = DECISION_LABELS[item.decision] ?? DECISION_LABELS.pending!;
  const data = item.decision === 'edited' && item.editedData ? item.editedData : item.data;
  const headingId = `item-${item.id}`;
  return (
    <li>
      <Panel className="space-y-3">
        <article aria-labelledby={headingId} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={headingId} className="text-base font-semibold text-ink">
              <span className="font-normal text-ink-muted">{type?.label ?? 'Entry'}: </span>
              <span data-user-content>{item.title || 'Untitled entry'}</span>
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {!item.cited ? <Badge tone="caution">{UNCITED_LABEL}</Badge> : null}
              <Badge tone={decision.tone}>{decision.label}</Badge>
            </div>
          </div>
          {type ? (
            <EntryView
              type={type}
              data={data}
              units={cat.units}
              industries={cat.industries}
              showTitle={false}
            />
          ) : null}
          <div className="space-y-1">
            <p className="text-sm font-medium text-ink">Where this comes from</p>
            {item.resolvedSources.length > 0 ? (
              <ul className="space-y-2">
                {item.resolvedSources.map((s, n) => (
                  <SourceItem key={n} source={s} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-muted">
                Nothing in your answers or documents says this. It is left out unless you accept it,
                and then it rests on you.
              </p>
            )}
          </div>
          {decide}
        </article>
      </Panel>
    </li>
  );
}

function decisionFor(
  proposal: Proposal,
  item: ProposedItem,
  type: EntryTypeDefinition | undefined,
  cat: Catalogue,
  interviewer: boolean,
): ReactNode {
  if (!interviewer || !type || proposal.status === 'superseded') return null;
  return (
    <ItemDecision
      ids={{
        repositoryId: proposal.repositoryId,
        sessionId: proposal.sessionId,
        proposalId: proposal.id,
      }}
      itemId={item.id}
      title={item.title || type.label}
      decision={item.decision}
      type={type}
      data={item.decision === 'edited' && item.editedData ? item.editedData : item.data}
      units={cat.units}
      industries={cat.industries}
    />
  );
}

function AiProposal({
  proposal,
  catalogue: cat,
  interviewer,
}: {
  proposal: Proposal;
  catalogue: Catalogue;
  interviewer: boolean;
}) {
  const cited = proposal.items.filter((i) => i.cited);
  const uncited = proposal.items.filter((i) => !i.cited);
  const accepted = proposal.items.filter(
    (i) => i.decision === 'accepted' || i.decision === 'edited',
  ).length;
  const ids = {
    repositoryId: proposal.repositoryId,
    sessionId: proposal.sessionId,
    proposalId: proposal.id,
  };
  return (
    <Section
      title="Proposed entries"
      description="Each entry shows the words of yours it comes from. Accept, edit or reject each one: nothing is added until you put the accepted entries into a draft, and the draft is yours to publish."
    >
      {interviewer ? (
        <Panel className="flex flex-wrap items-start gap-3">
          <AcceptCitedForm {...ids} />
          <DraftForm {...ids} accepted={accepted} />
        </Panel>
      ) : null}
      {cited.length === 0 ? (
        <p className="text-base text-ink-muted">
          No entry could be traced to your material. Write the entries yourself below.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Entries from your material">
          {cited.map((item) => {
            const type = entryType(cat.types, item.typeId);
            return (
              <ItemCard
                key={item.id}
                item={item}
                type={type}
                catalogue={cat}
                decide={decisionFor(proposal, item, type, cat, interviewer)}
              />
            );
          })}
        </ul>
      )}
      {uncited.length > 0 ? (
        <details className="rounded-lg border border-line bg-surface-muted p-3">
          <summary className="cursor-pointer text-base font-medium text-ink">
            {UNCITED_LABEL} ({uncited.length})
          </summary>
          <p className="mt-2 text-sm text-ink-muted">
            AI suggested these, but could not point to where you said them. They are left out unless
            you accept them.
          </p>
          <ul className="mt-3 space-y-3" aria-label="Suggestions, not from your material">
            {uncited.map((item) => {
              const type = entryType(cat.types, item.typeId);
              return (
                <ItemCard
                  key={item.id}
                  item={item}
                  type={type}
                  catalogue={cat}
                  decide={decisionFor(proposal, item, type, cat, interviewer)}
                />
              );
            })}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}

function ManualPath({
  session,
  catalogue: cat,
  written,
}: {
  session: CaptureSession;
  catalogue: Catalogue;
  written: Proposal | null;
}) {
  const answered = session.questions.filter((q) =>
    session.answers.some((a) => a.questionKey === q.key),
  );
  return (
    <Section
      title="Write entries yourself"
      description="Your answers are beside empty entries. Fill one in and add it: it goes into your draft, with your answer as its source."
    >
      {answered.length === 0 ? (
        <EmptyState
          title="Answer some questions first"
          explanation="Your answers appear here beside the entries they can become."
          action={
            <ButtonLink href={capturePaths.interview(session.repositoryId, session.id)}>
              Go to the interview
            </ButtonLink>
          }
        />
      ) : (
        <ul className="space-y-4" aria-label="Your answers and entries to write">
          {answered.map((question) => {
            const answers = session.answers.filter((a) => a.questionKey === question.key);
            const types = question.typeIds
              .map((id) => entryType(cat.types, id))
              .filter((t): t is EntryTypeDefinition => t !== undefined);
            const headingId = `write-${question.key}`;
            return (
              <li key={question.key}>
                <Panel>
                  <section
                    aria-labelledby={headingId}
                    className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
                  >
                    <div className="space-y-2">
                      <h3 id={headingId} className="text-base font-semibold text-ink">
                        {question.question}
                      </h3>
                      {answers.map((a) => (
                        <blockquote
                          key={a.id}
                          className="border-l-2 border-line-strong pl-3 text-base whitespace-pre-wrap text-ink"
                          data-user-content
                        >
                          {a.answer}
                        </blockquote>
                      ))}
                    </div>
                    <div>
                      <ManualEntryForm
                        repositoryId={session.repositoryId}
                        sessionId={session.id}
                        questionKey={question.key}
                        answerIds={answers.map((a) => a.id)}
                        types={types}
                        units={cat.units}
                        industries={cat.industries}
                      />
                    </div>
                  </section>
                </Panel>
              </li>
            );
          })}
        </ul>
      )}
      {written && written.items.length > 0 ? (
        <Panel className="space-y-2">
          <h3 className="text-base font-semibold text-ink">Entries you wrote</h3>
          <ul className="space-y-1">
            {written.items.map((item) => (
              <li key={item.id} className="text-base text-ink">
                <span className="text-ink-muted">
                  {entryType(cat.types, item.typeId)?.label ?? 'Entry'}:{' '}
                </span>
                <span data-user-content>{item.title || 'Untitled entry'}</span>
              </li>
            ))}
          </ul>
          {written.draftId ? (
            <ButtonLink href={capturePaths.draft(session.repositoryId, written.draftId)}>
              Open the draft
            </ButtonLink>
          ) : null}
        </Panel>
      ) : null}
    </Section>
  );
}

export async function ReviewScreen({
  id,
  sessionId,
  searchParams,
}: {
  id: string;
  sessionId: string;
  searchParams: SearchParams;
}) {
  const context = await captureContext(id);
  const session = await sessionFor(context, sessionId);
  const db = appDatabase();
  const cat = await catalogue(context.actor);
  const interviewer =
    canCapture(context) &&
    session.createdBy ===
      (context.actor.kind === 'agent' ? context.actor.onBehalfOf : context.actor.id);
  const summaries = await listProposals(db, context.actor, { sessionId: session.id });
  const latestAi = summaries.find((p) => !p.manual && p.status !== 'superseded');
  const latestManual = summaries.find((p) => p.manual && p.status !== 'superseded');
  const [proposal, written] = await Promise.all([
    latestAi
      ? getProposal(db, context.actor, { sessionId: session.id, proposalId: latestAi.id })
      : null,
    latestManual
      ? getProposal(db, context.actor, { sessionId: session.id, proposalId: latestManual.id })
      : null,
  ]);
  const connected = await aiConnected();
  const organised = param(await searchParams, 'organised') === '1';
  const draftId = proposal?.draftId ?? written?.draftId ?? null;
  return (
    <div className="space-y-6">
      <Section
        title="Review what was captured"
        description={`Interview started ${formatDateTime(session.createdAt)}: ${session.answers.length} ${
          session.answers.length === 1 ? 'answer' : 'answers'
        } and ${session.materials.length} ${session.materials.length === 1 ? 'document' : 'documents'}.`}
        actions={
          <>
            <ButtonLink href={capturePaths.interview(context.repository.id, session.id)} size="sm">
              Back to the interview
            </ButtonLink>
            {draftId ? (
              <ButtonLink
                href={capturePaths.draft(context.repository.id, draftId)}
                size="sm"
                variant="primary"
              >
                Open the draft
              </ButtonLink>
            ) : null}
          </>
        }
      >
        {organised && proposal ? (
          <Confirmation>
            <Sparkles aria-hidden className="mr-1.5 inline size-4" />
            Your material is organised into {proposal.items.length}{' '}
            {proposal.items.length === 1 ? 'proposed entry' : 'proposed entries'}. Nothing is added
            until you accept it.
          </Confirmation>
        ) : null}
        {!connected && !proposal ? (
          <p role="note" className="rounded-lg border border-line bg-surface-muted p-3 text-base">
            {ERROR_CODES.AI_NOT_CONNECTED.message} Write each entry yourself, beside your answers.
          </p>
        ) : null}
      </Section>
      {proposal ? (
        <AiProposal proposal={proposal} catalogue={cat} interviewer={interviewer} />
      ) : null}
      {interviewer ? <ManualPath session={session} catalogue={cat} written={written} /> : null}
    </div>
  );
}
