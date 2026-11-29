import { cva, type VariantProps } from 'class-variance-authority';
import type { ReactNode } from 'react';
import { Globe, Lock, Sparkles, Users } from 'lucide-react';
import { STATUS_LABELS, type AiInvolvement, type Basis } from '@playbook/contracts';
import { cn } from '../cn';

export const badgeVariants = cva(
  'inline-flex items-center gap-1 whitespace-nowrap rounded-sm border px-1.5 py-px text-xs font-medium [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      tone: {
        neutral: 'border-line bg-neutral-soft text-ink-muted',
        accent: 'border-accent/20 bg-accent-soft text-accent-ink',
        positive: 'border-positive/20 bg-positive-soft text-positive',
        caution: 'border-caution/20 bg-caution-soft text-caution',
        critical: 'border-critical/20 bg-critical-soft text-critical',
        insight: 'border-insight/20 bg-insight-soft text-insight',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
}

/** A small label for a status or category. */
export function Badge({ tone, icon, children, className, title }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} title={title}>
      {icon}
      {children}
    </span>
  );
}

const BASIS_TONES: Record<Basis, BadgeTone> = {
  'verified-fact': 'positive',
  'industry-knowledge': 'insight',
  assumption: 'caution',
  'expert-knowledge': 'accent',
};

const BASIS_EXPLANATIONS: Record<Basis, string> = {
  'verified-fact': 'Confirmed from company data, or stated by someone in the company.',
  'industry-knowledge': 'True of many companies; not checked for this one.',
  assumption: 'Believed, not confirmed. Confirm it when you can.',
  'expert-knowledge': "Written by the playbook's author.",
};

/** What a statement rests on: verified, industry knowledge, assumption or from the author. */
export function BasisBadge({ basis, className }: { basis: Basis; className?: string }) {
  return (
    <Badge tone={BASIS_TONES[basis]} className={className} title={BASIS_EXPLANATIONS[basis]}>
      {STATUS_LABELS.basis[basis]}
    </Badge>
  );
}

/** Shows whether AI suggested this. Renders nothing when a person wrote it. */
export function AiBadge({ ai, className }: { ai: AiInvolvement; className?: string }) {
  if (ai === 'none') return null;
  return (
    <Badge tone="neutral" icon={<Sparkles aria-hidden />} className={className}>
      {STATUS_LABELS.ai[ai]}
    </Badge>
  );
}

export type Visibility = keyof typeof STATUS_LABELS.visibility;

const VISIBILITY_ICONS: Record<Visibility, ReactNode> = {
  private: <Lock aria-hidden />,
  shared: <Users aria-hidden />,
  public: <Globe aria-hidden />,
};

/** Who can see a repository: private, shared or public. */
export function VisibilityBadge({
  visibility,
  className,
}: {
  visibility: Visibility;
  className?: string;
}) {
  return (
    <Badge
      tone={visibility === 'public' ? 'accent' : 'neutral'}
      icon={VISIBILITY_ICONS[visibility]}
      className={className}
    >
      {STATUS_LABELS.visibility[visibility]}
    </Badge>
  );
}

type StatusLabelGroups = {
  automation: typeof STATUS_LABELS.automation;
  run: typeof STATUS_LABELS.run;
  changeRequest: typeof STATUS_LABELS.changeRequest;
  connection: typeof STATUS_LABELS.connection;
  connector: typeof STATUS_LABELS.connector;
};
export type StatusKind = keyof StatusLabelGroups;
export type StatusOf<K extends StatusKind> = keyof StatusLabelGroups[K] & string;

const STATUS_TONES: { [K in StatusKind]: Record<StatusOf<K>, BadgeTone> } = {
  automation: {
    draft: 'neutral',
    tested: 'caution',
    approved: 'accent',
    active: 'positive',
    paused: 'caution',
    retired: 'neutral',
  },
  run: {
    queued: 'neutral',
    running: 'accent',
    'waiting-for-approval': 'caution',
    succeeded: 'positive',
    failed: 'critical',
    cancelled: 'neutral',
  },
  changeRequest: { open: 'accent', merged: 'positive', closed: 'neutral' },
  connection: {
    pending: 'neutral',
    connected: 'positive',
    error: 'critical',
    disconnected: 'neutral',
  },
  connector: { available: 'positive', 'not-yet-available': 'neutral' },
};

export interface StatusBadgeProps<K extends StatusKind> {
  kind: K;
  status: StatusOf<K>;
  className?: string;
}

/** The status of an automation, run, change request, connected app or app, in screen words. */
export function StatusBadge<K extends StatusKind>({
  kind,
  status,
  className,
}: StatusBadgeProps<K>) {
  const labels = STATUS_LABELS[kind] as Record<string, string>;
  const tones = STATUS_TONES[kind] as Record<string, BadgeTone>;
  return (
    <Badge tone={tones[status] ?? 'neutral'} className={className}>
      {labels[status] ?? status}
    </Badge>
  );
}

/** Shown on an approved automation whose inputs changed, so it must be approved again. */
export function NeedsApprovalAgainBadge({ className }: { className?: string }) {
  return (
    <Badge tone="caution" className={className}>
      {STATUS_LABELS.automationInvalidated}
    </Badge>
  );
}
