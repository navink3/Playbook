/**
 * One repository in the library: what it is for, who publishes it, its latest release, its tags
 * and, after a search, what the words matched. Pure: everything it shows is passed in.
 */
import Link from 'next/link';
import { GitFork, Star, Tag } from 'lucide-react';
import type { MatchedPart, Organisation, RepositoryDetails } from '@hub/core';
import { Badge, VisibilityBadge, formatDate } from '../../ui';
import { forkText, listText, matchedText, ratingText } from './labels';

export interface RepositoryCardProps {
  repository: RepositoryDetails;
  /** The publishing organisation; left out on its own author page. */
  creator?: Pick<Organisation, 'name' | 'slug'>;
  forkCount: number;
  /** Its reviews' average and number (change request 046), when it has any. */
  rating?: { average: number; count: number };
  matched?: readonly MatchedPart[];
  /** Industry labels by code. */
  industryLabels: ReadonlyMap<string, string>;
}

function Detail({ term, values }: { term: string; values: readonly string[] }) {
  if (values.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-1.5">
      <dt className="text-ink-muted">{term}:</dt>
      <dd className="text-ink" data-user-content>
        {listText(values)}
      </dd>
    </div>
  );
}

export function RepositoryCard({
  repository,
  creator,
  forkCount,
  rating,
  matched = [],
  industryLabels,
}: RepositoryCardProps) {
  const release = repository.latestRelease;
  const forks = forkText(forkCount);
  const rated = ratingText(rating);
  const matches = matchedText(matched);
  const industries = repository.industryCodes.map((code) => industryLabels.get(code) ?? code);
  const headingId = `repository-${repository.id}`;
  return (
    <article
      aria-labelledby={headingId}
      className="rounded-lg border border-line bg-surface p-4 shadow-raised"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h3 id={headingId} className="text-lg font-semibold">
            <Link href={`/repositories/${repository.id}`} className="text-accent hover:underline">
              <span data-user-content>{repository.name}</span>
            </Link>
          </h3>
          {creator ? (
            <p className="text-sm text-ink-muted">
              By{' '}
              <Link href={`/creators/${creator.slug}`} className="text-ink hover:underline">
                <span data-user-content>{creator.name}</span>
              </Link>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <VisibilityBadge visibility={repository.visibility} />
          {release ? (
            <Badge tone="positive" icon={<Tag aria-hidden />}>
              Release {release.version}
            </Badge>
          ) : null}
        </div>
      </div>
      {repository.summary ? (
        <p className="mt-2 text-base text-ink" data-user-content>
          {repository.summary}
        </p>
      ) : null}
      <dl className="mt-3 space-y-1 text-sm">
        {repository.objective ? <Detail term="Objective" values={[repository.objective]} /> : null}
        <Detail term="Industries" values={industries} />
        <Detail term="Business functions" values={repository.functions} />
        <Detail term="Use cases" values={repository.useCases} />
      </dl>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
        {release ? (
          <span>
            Released <time dateTime={release.createdAt}>{formatDate(release.createdAt)}</time>
          </span>
        ) : null}
        {rated ? (
          <Link
            href={`/repositories/${repository.id}/reviews`}
            className="inline-flex items-center gap-1 text-ink-muted hover:underline"
          >
            <Star aria-hidden className="size-3.5 fill-current text-caution" />
            {rated}
          </Link>
        ) : null}
        {forks ? (
          <span className="inline-flex items-center gap-1">
            <GitFork aria-hidden className="size-3.5" />
            {forks}
          </span>
        ) : null}
        {matches ? <span>{matches}</span> : null}
      </p>
    </article>
  );
}
