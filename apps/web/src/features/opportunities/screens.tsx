/**
 * The Opportunities screens, as server components: every playbook the company can see, ranked by
 * how well what Playbook knows about the company fits it; and one playbook with each thing it needs,
 * what of the company's matches it, the cautions and the automations it could switch on. Nothing is
 * stored; each visit works it out again.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Compass } from 'lucide-react';
import { PlaybookError } from '@playbook/contracts';
import {
  appDatabase,
  getOpportunity,
  scanOpportunities,
  type OpportunitySummary,
} from '@playbook/core';
import {
  AiBadge,
  Badge,
  BasisBadge,
  ButtonLink,
  EmptyState,
  PageHeader,
  Panel,
  Section,
} from '../../ui';
import { aiConnected } from '../authoring/server';
import { requireOrganisation } from '../identity/server';
import { requireUuid } from '../repository/server';
import { ExplainOpportunityForm } from './forms';
import {
  FIT_LABELS,
  FIT_TONES,
  MATCH_LABELS,
  MATCH_TONES,
  OPPORTUNITIES_PATH,
  needsSentence,
  nextStepOf,
  opportunityHref,
  type FitName,
  type NextStepLink,
} from './labels';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const FIT_FILTERS: FitName[] = ['strong', 'partial', 'low'];

function fitParam(params: Record<string, string | string[] | undefined>): FitName | undefined {
  const raw = Array.isArray(params.fit) ? params.fit[0] : params.fit;
  return FIT_FILTERS.includes(raw as FitName) ? (raw as FitName) : undefined;
}

function repositoryHref(repositoryId: string, rest = ''): string {
  return `/repositories/${encodeURIComponent(repositoryId)}${rest}`;
}

/** Adapting the company's copy, or forking the playbook: only for people who may (nextStepOf). */
function NextStep({ step }: { step: NextStepLink | null }) {
  return step ? (
    <ButtonLink href={step.href} variant="primary">
      {step.label}
    </ButtonLink>
  ) : null;
}

function OpportunityCard({ opportunity }: { opportunity: OpportunitySummary }) {
  const ready = opportunity.recipes.filter((r) => r.ready).length;
  const industry = opportunity.cautions.find((c) => c.kind === 'industry');
  return (
    <Panel className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={opportunityHref(opportunity.repository.id)}
          className="text-base font-semibold text-accent"
        >
          <span data-user-content>{opportunity.repository.name}</span>
        </Link>
        <Badge tone={FIT_TONES[opportunity.fit]}>{FIT_LABELS[opportunity.fit]}</Badge>
        {opportunity.fork ? <Badge tone="neutral">You have a copy</Badge> : null}
      </div>
      <p className="text-sm text-ink-muted">
        By <span data-user-content>{opportunity.creator.name}</span>, version{' '}
        {opportunity.release.version}
      </p>
      {opportunity.repository.summary ? (
        <p className="text-base" data-user-content>
          {opportunity.repository.summary}
        </p>
      ) : null}
      <p className="text-base">{needsSentence(opportunity.needs)}</p>
      {opportunity.recipes.length > 0 ? (
        <p className="text-sm text-ink-muted">
          {ready > 0
            ? `${ready} of its ${opportunity.recipes.length} automations could be switched on with the data you have.`
            : `None of its ${opportunity.recipes.length} automations has all the data it needs yet.`}
        </p>
      ) : null}
      {industry ? (
        <p className="text-sm text-caution" data-user-content>
          {industry.text}
        </p>
      ) : null}
    </Panel>
  );
}

export async function OpportunitiesScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { actor } = await requireOrganisation(OPPORTUNITIES_PATH);
  const all = await scanOpportunities(appDatabase(), actor, {});
  const fit = fitParam(params);
  const shown = fit ? all.filter((o) => o.fit === fit) : all;
  const count = (f: FitName) => all.filter((o) => o.fit === f).length;
  return (
    <>
      <PageHeader
        title="Opportunities"
        description="Playbooks in the Library ranked by how well they fit your company, from what Playbook knows about your systems and data. Nothing is shared: the people who wrote them do not learn that you looked."
      />
      <div className="space-y-8">
        <p className="max-w-3xl text-sm text-ink-muted">
          The more Playbook knows, the better this works: add the{' '}
          <Link href="/company" className="text-accent underline underline-offset-2">
            systems you use and your key figures
          </Link>{' '}
          to the Company Brain, upload{' '}
          <Link href="/data" className="text-accent underline underline-offset-2">
            your data
          </Link>
          , and{' '}
          <Link href="/connections" className="text-accent underline underline-offset-2">
            connect your apps
          </Link>
          . The scan reads only names, columns and units, never your records.
        </p>
        <nav aria-label="Fit" className="flex flex-wrap gap-2 text-sm">
          {[undefined, ...FIT_FILTERS].map((f) => (
            <Link
              key={f ?? 'all'}
              href={f ? `${OPPORTUNITIES_PATH}?fit=${f}` : OPPORTUNITIES_PATH}
              aria-current={f === fit ? 'true' : undefined}
              className={
                f === fit
                  ? 'rounded-md border border-accent bg-accent-soft px-2 py-1 font-medium text-accent-ink'
                  : 'rounded-md border border-line px-2 py-1 text-accent'
              }
            >
              {f ? `${FIT_LABELS[f]} (${count(f)})` : `All (${all.length})`}
            </Link>
          ))}
        </nav>
        {shown.length === 0 ? (
          <EmptyState
            icon={<Compass />}
            title={all.length === 0 ? 'No playbooks to check yet' : 'None with this fit'}
            explanation={
              all.length === 0
                ? 'When playbooks are published in the Library or shared with you, how well each fits your company appears here.'
                : 'Choose another fit above.'
            }
          />
        ) : (
          <ul className="space-y-4" aria-label="Playbooks by fit">
            {shown.map((o) => (
              <li key={o.repository.id}>
                <OpportunityCard opportunity={o} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export async function OpportunityScreen({ repositoryId }: { repositoryId: string }) {
  const { actor, organisation } = await requireOrganisation(opportunityHref(repositoryId));
  let opportunity;
  try {
    opportunity = await getOpportunity(appDatabase(), actor, {
      repositoryId: requireUuid(repositoryId),
    });
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const connected = await aiConnected();
  return (
    <>
      <PageHeader
        title={opportunity.repository.name}
        breadcrumbs={[{ label: 'Opportunities', href: OPPORTUNITIES_PATH }]}
        badges={<Badge tone={FIT_TONES[opportunity.fit]}>{FIT_LABELS[opportunity.fit]}</Badge>}
        description={
          <>
            By <span data-user-content>{opportunity.creator.name}</span>, version{' '}
            {opportunity.release.version}. {needsSentence(opportunity.needs)}
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={repositoryHref(opportunity.repository.id)}>
              Read the playbook
            </ButtonLink>
            <NextStep step={nextStepOf(opportunity, organisation.role)} />
          </div>
        }
      />
      <div className="space-y-8">
        <Section
          title="What it needs"
          description="Each piece of data the playbook works from, and what of yours matches it. Matching is by name, kind of data, unit and columns; check each before relying on it."
        >
          {opportunity.requirements.length === 0 ? (
            <p className="text-base text-ink-muted">It lists no data it needs.</p>
          ) : (
            <ul className="space-y-3" aria-label="What it needs">
              {opportunity.requirements.map((r) => (
                <li key={r.entryId}>
                  <Panel className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium" data-user-content>
                        {r.title}
                      </span>
                      {r.essential ? <Badge tone="neutral">Essential</Badge> : null}
                      <Badge tone={MATCH_TONES[r.match.status]}>
                        {MATCH_LABELS[r.match.status]}
                      </Badge>
                    </div>
                    {r.match.candidate ? (
                      <p className="flex flex-wrap items-center gap-2 text-sm">
                        From <span data-user-content>{r.match.candidate.label}</span>
                        <BasisBadge basis={r.match.candidate.basis} />
                      </p>
                    ) : null}
                    <ul className="list-disc pl-5 text-sm text-ink-muted" data-user-content>
                      {r.match.reasons.map((reason, i) => (
                        <li key={i}>{reason}</li>
                      ))}
                    </ul>
                  </Panel>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {opportunity.cautions.length > 0 ? (
          <Section title="Check before adopting">
            <ul className="list-disc space-y-1 pl-5 text-base" aria-label="Check before adopting">
              {opportunity.cautions.map((c, i) => (
                <li
                  key={i}
                  className={c.kind === 'industry' ? 'text-caution' : undefined}
                  data-user-content
                >
                  {c.text}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {opportunity.recipes.length > 0 ? (
          <Section
            title="Automations it offers"
            description="Each runs only after you fork the playbook, link your data, test it and have it approved."
          >
            <ul className="space-y-2" aria-label="Automations it offers">
              {opportunity.recipes.map((r) => (
                <li key={r.entryId} className="text-base">
                  <span className="font-medium" data-user-content>
                    {r.title}
                  </span>
                  {': '}
                  {r.ready ? (
                    'you have the data it needs.'
                  ) : (
                    <>
                      still needs <span data-user-content>{r.missing.join(', ')}</span>.
                    </>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        <Section
          title="Why it fits"
          description="The fit above is worked out by rules from what Playbook knows. AI can add a short reason, citing the playbook and your Company Brain."
        >
          {connected ? (
            <div className="space-y-2">
              <AiBadge ai="ai-proposed" />
              <ExplainOpportunityForm repositoryId={opportunity.repository.id} />
            </div>
          ) : (
            <p className="text-sm text-ink-muted">
              AI is not connected yet, so there is no written reason. The fit above does not need
              it.
            </p>
          )}
        </Section>
      </div>
    </>
  );
}
