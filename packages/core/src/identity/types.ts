/**
 * Shapes the identity services return. They follow the C9 schemas (Organisation, Member,
 * Invitation, Group) so the REST API (WP-21) can return them as they are.
 */
import type { GroupKind, OrgRole } from '@hub/contracts';

export type PublisherStatus = 'none' | 'verified' | 'featured' | 'suspended';
export type GroupMemberStatus = 'invited' | 'active' | 'declined' | 'left' | 'removed';

/** A signed-in person, from their session. */
export interface SignedInPerson {
  userId: string;
  name: string;
  email: string;
  /** The session the person signed in with. Used to switch organisation. */
  sessionToken: string;
  /** The organisation the session is working in, before membership is checked. */
  activeOrganizationId: string | null;
}

/** The person behind an identity operation that is not taken inside an organisation. */
export interface PersonRef {
  kind: 'user';
  id: string;
}

export interface Organisation {
  id: string;
  name: string;
  /** The organisation's address, such as acme-ltd. Used to invite it to a portfolio. */
  slug: string;
  logo?: string;
  industryCode?: string;
  publisherStatus?: PublisherStatus;
  publisherBio?: string;
  createdAt: string;
  /** The organisation's automation pause switch, for its own members only (change request 032). */
  automationsPaused?: { paused: boolean; pausedAt?: string; pausedBy?: string };
}

/** An organisation the person belongs to, with their role in it. */
export interface MyOrganisation {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
}

export interface Member {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: OrgRole;
  status: string;
  expiresAt: string;
}

/** An invitation as the person it was sent to sees it, on the page their email links to. */
export interface InvitationForPerson {
  id: string;
  /** False when the invitation was sent to another email address; nothing else is shown then. */
  forThisPerson: boolean;
  organisationName?: string;
  inviterName?: string;
  role?: OrgRole;
  /** pending, accepted, rejected or canceled. */
  status?: string;
  expired?: boolean;
}

export interface GroupMemberSummary {
  orgId: string;
  name: string;
  status: GroupMemberStatus;
}

export interface Group {
  id: string;
  ownerOrgId: string;
  kind: GroupKind;
  name: string;
  description?: string;
  /** The owner sees every member; a member organisation sees its own row only. */
  members?: GroupMemberSummary[];
}

/** A portfolio as one organisation sees it: one it owns, or one it was invited to or belongs to. */
export interface GroupForOrganisation extends Group {
  /** Whether the organisation acting owns the portfolio. */
  owned: boolean;
  /** The owner organisation's name. */
  ownerName: string;
  /** For portfolios the organisation was invited to or belongs to: its own status. */
  status?: GroupMemberStatus;
}

export interface PlatformStatus {
  isOperator: boolean;
  publisherStatus: PublisherStatus;
  publisherStatusReason: string | null;
}

export interface OrganisationLimits {
  aiMonthlyLimitUsd: number;
  automationRunsPerDay: number;
}
