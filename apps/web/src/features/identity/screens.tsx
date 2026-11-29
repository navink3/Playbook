/**
 * The identity screens, as server components. Route files under app/ only render these. Data comes
 * from @playbook/core services with the request's actor; anything the actor cannot see is a 404 (not
 * found, not forbidden, and the organisation directory rule).
 */
import { notFound, redirect } from 'next/navigation';
import { PlaybookError, TERMS, type OrgRole } from '@playbook/contracts';
import { loadIndustries } from '@playbook/contracts/data';
import {
  appDatabase,
  getInvitationForPerson,
  getOrganization,
  listGroups,
  listInvitations,
  listMembers,
  type GroupForOrganisation,
  type GroupMemberStatus,
  type Invitation,
  type Member,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  formatDate,
  type BadgeTone,
} from '../../ui';
import {
  ConfirmEmailForm,
  NewPasswordForm,
  ResetRequestForm,
  SignInForm,
  SignUpForm,
} from './auth-forms';
import { safeNext } from './form-state';
import { InvitationResponse } from './invitation-response';
import { InviteMemberForm, MemberRoleForm, RemoveMemberForm } from './member-forms';
import {
  LeaveOrganisationForm,
  NewOrganisationForm,
  OrganisationProfileForm,
  type IndustryOption,
} from './organisation-forms';
import {
  CreateGroupForm,
  InviteGroupMemberForm,
  RemoveGroupMemberForm,
  RespondToGroupForm,
} from './portfolio-forms';
import { ROLE_LABELS, assignableRoles, managesPeople } from './roles';
import { currentPerson, requireOrganisation, requirePerson } from './server';
import { SettingsTabs } from './settings-tabs';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function param(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return typeof value === 'string' ? value : '';
}

/** Runs a service read; NOT_FOUND becomes the 404 page. */
async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

function industryOptions(): IndustryOption[] {
  return loadIndustries()
    .industries.map((i) => ({ code: i.code, label: i.label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
}

// ------------------------------------------------------------ signed out

export async function SignInScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNext(param(params, 'next'));
  if (await currentPerson()) redirect(next);
  return (
    <SignInForm
      next={next}
      passwordWasReset={param(params, 'reset') === '1'}
      emailConfirmed={param(params, 'confirmed') === '1'}
    />
  );
}

export async function SignUpScreen({ searchParams }: { searchParams: SearchParams }) {
  const next = safeNext(param(await searchParams, 'next'), '/organisations/new');
  if (await currentPerson()) redirect(next);
  return <SignUpForm next={next} />;
}

/** The page a confirmation link opens (EMAIL_VERIFICATION required). */
export async function VerifyEmailScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const token = param(params, 'token');
  if (!token)
    return (
      <Panel className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          This link is not complete
        </h1>
        <p className="text-base text-ink-muted">
          Open the link from the email again, or copy all of it into the address bar. To get a new
          link, sign in with your email address and password.
        </p>
        <ButtonLink href="/sign-in" variant="primary">
          Sign in
        </ButtonLink>
      </Panel>
    );
  return <ConfirmEmailForm token={token} next={safeNext(param(params, 'next'), '')} />;
}

export async function ResetPasswordScreen({ searchParams }: { searchParams: SearchParams }) {
  const token = param(await searchParams, 'token');
  return token ? <NewPasswordForm token={token} /> : <ResetRequestForm />;
}

export async function InvitationScreen({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const here = `/invitations/${encodeURIComponent(token)}`;
  const person = await currentPerson();
  if (!person)
    return (
      <Panel className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Join an organisation</h1>
        <p className="text-base text-ink-muted">
          You have been invited to join an organisation on Playbook. Sign in, or create an account,
          with the email address the invitation was sent to.
        </p>
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={`/sign-in?next=${encodeURIComponent(here)}`} variant="primary">
            Sign in
          </ButtonLink>
          <ButtonLink href={`/sign-up?next=${encodeURIComponent(here)}`}>
            Create an account
          </ButtonLink>
        </div>
      </Panel>
    );

  const invitation = await orNotFound(
    getInvitationForPerson({ kind: 'user', id: person.userId }, { invitationId: token }),
  ).catch((error: unknown) => {
    // A token that is not an invitation id at all is simply not found.
    if (error instanceof PlaybookError && error.code === 'VALIDATION_FAILED') notFound();
    throw error;
  });

  let body;
  if (!invitation.forThisPerson)
    body = (
      <p className="text-base text-ink-muted">
        This invitation was sent to a different email address. You are signed in as {person.email}.
        Sign out, then sign in with the address the invitation was sent to.
      </p>
    );
  else if (invitation.status !== 'pending')
    body = (
      <p className="text-base text-ink-muted">
        This invitation has already been answered or was withdrawn. Ask {invitation.inviterName} to
        invite you again if you still need to join.
      </p>
    );
  else if (invitation.expired)
    body = (
      <p className="text-base text-ink-muted">
        This invitation has expired. Ask {invitation.inviterName} to invite you again.
      </p>
    );
  else
    body = (
      <>
        <p className="text-base text-ink">
          {invitation.inviterName} invited you to join{' '}
          <strong className="font-semibold">{invitation.organisationName}</strong> as{' '}
          {ROLE_LABELS[invitation.role!]}.
        </p>
        <InvitationResponse invitationId={invitation.id} />
      </>
    );

  return (
    <Panel className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">
        {invitation.forThisPerson && invitation.organisationName
          ? `Join ${invitation.organisationName}`
          : 'Join an organisation'}
      </h1>
      {body}
    </Panel>
  );
}

// ------------------------------------------------------------ organisations

export async function NewOrganisationScreen() {
  await requirePerson('/organisations/new');
  return (
    <>
      <PageHeader
        title="New organisation"
        description="Your company, fund or practice on Playbook. You will be its owner and can invite others."
      />
      <NewOrganisationForm industries={industryOptions()} />
    </>
  );
}

export async function OrganisationSettingsScreen() {
  const { actor, organisation } = await requireOrganisation('/settings');
  const profile = await orNotFound(
    getOrganization(appDatabase(), actor, { organizationId: actor.orgId }),
  );
  return (
    <>
      <PageHeader
        title="Organisation"
        description={`Details of ${profile.name}. Your role here is ${ROLE_LABELS[organisation.role]}.`}
      />
      <SettingsTabs current="organisation-settings" />
      <div className="space-y-8">
        <Section title="Details">
          <OrganisationProfileForm
            organisation={{
              name: profile.name,
              slug: profile.slug,
              ...(profile.industryCode ? { industryCode: profile.industryCode } : {}),
              ...(profile.publisherBio ? { publisherBio: profile.publisherBio } : {}),
            }}
            industries={industryOptions()}
            canEdit={managesPeople(organisation.role)}
          />
        </Section>
        <Section title="Leave this organisation">
          <LeaveOrganisationForm organisationName={profile.name} />
        </Section>
      </div>
    </>
  );
}

// ------------------------------------------------------------ people

function rolesFor(viewer: OrgRole, member: Member): readonly OrgRole[] | null {
  if (!managesPeople(viewer)) return null;
  if (member.role === 'owner' && viewer !== 'owner') return null;
  return assignableRoles(viewer);
}

export async function MembersScreen() {
  const { actor, organisation, person } = await requireOrganisation('/settings/members');
  const db = appDatabase();
  const [members, invitations] = await Promise.all([
    orNotFound(listMembers(db, actor, { organizationId: actor.orgId })),
    orNotFound(listInvitations(db, actor, { organizationId: actor.orgId })),
  ]);
  const manages = managesPeople(organisation.role);
  return (
    <>
      <PageHeader
        title="People"
        description={`Everyone in ${organisation.name} and what they can do.`}
      />
      <SettingsTabs current="members" />
      <div className="space-y-8">
        <Section title="Members">
          <Panel className="p-0">
            <DataTable<Member>
              caption={`Members of ${organisation.name}`}
              captionHidden
              rows={members}
              rowKey={(m) => m.id}
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  cell: (m) => (
                    <div>
                      <span className="font-medium" data-user-content>
                        {m.name}
                      </span>
                      {m.userId === person.userId ? (
                        <span className="text-ink-muted"> (you)</span>
                      ) : null}
                      <div className="text-sm text-ink-muted" data-user-content>
                        {m.email}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'role',
                  header: 'Role',
                  width: 'w-64',
                  cell: (m) => {
                    const roles = rolesFor(organisation.role, m);
                    return roles ? (
                      <MemberRoleForm memberId={m.id} name={m.name} role={m.role} roles={roles} />
                    ) : (
                      ROLE_LABELS[m.role]
                    );
                  },
                },
                {
                  key: 'joined',
                  header: 'Joined',
                  width: 'w-40',
                  cell: (m) => formatDate(m.createdAt),
                },
                {
                  key: 'actions',
                  header: <span className="sr-only">Actions</span>,
                  width: 'w-28',
                  align: 'right',
                  cell: (m) =>
                    rolesFor(organisation.role, m) && m.userId !== person.userId ? (
                      <RemoveMemberForm memberId={m.id} name={m.name} />
                    ) : null,
                },
              ]}
            />
          </Panel>
        </Section>
        {manages ? (
          <Section
            title="Invite someone"
            description="They get an email with a link to join. The invitation lasts seven days."
          >
            <Panel>
              <InviteMemberForm roles={assignableRoles(organisation.role)} />
            </Panel>
          </Section>
        ) : null}
        <Section title="Invitations waiting for an answer">
          <DataTable<Invitation>
            caption="Invitations waiting for an answer"
            captionHidden
            rows={invitations}
            rowKey={(i) => i.id}
            empty={<EmptyState title="No invitations waiting" />}
            columns={[
              {
                key: 'email',
                header: 'Email address',
                cell: (i) => <span data-user-content>{i.email}</span>,
              },
              { key: 'role', header: 'Role', cell: (i) => ROLE_LABELS[i.role] },
              { key: 'expires', header: 'Expires', cell: (i) => formatDate(i.expiresAt) },
            ]}
          />
        </Section>
      </div>
    </>
  );
}

// ------------------------------------------------------------ portfolios

const GROUP_STATUS: Record<GroupMemberStatus, { label: string; tone: BadgeTone }> = {
  invited: { label: 'Invited', tone: 'caution' },
  active: { label: 'Member', tone: 'positive' },
  declined: { label: 'Declined', tone: 'neutral' },
  left: { label: 'Left', tone: 'neutral' },
  removed: { label: 'Removed', tone: 'neutral' },
};

function GroupStatusBadge({ status }: { status: GroupMemberStatus }) {
  return <Badge tone={GROUP_STATUS[status].tone}>{GROUP_STATUS[status].label}</Badge>;
}

function kindLabel(kind: GroupForOrganisation['kind']): string {
  return kind === 'portfolio' ? TERMS.group.label : 'Network';
}

function OwnedGroup({ group, manages }: { group: GroupForOrganisation; manages: boolean }) {
  const members = group.members ?? [];
  return (
    <Panel className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-ink" data-user-content>
          {group.name}
        </h3>
        <Badge>{kindLabel(group.kind)}</Badge>
      </div>
      {group.description ? (
        <p className="text-sm text-ink-muted" data-user-content>
          {group.description}
        </p>
      ) : null}
      <DataTable
        caption={`Organisations in ${group.name}`}
        rows={members}
        rowKey={(m) => m.orgId}
        empty={<p className="text-sm text-ink-muted">No organisations yet. Invite one below.</p>}
        columns={[
          {
            key: 'name',
            header: 'Organisation',
            cell: (m) =>
              m.name ? (
                <span data-user-content>{m.name}</span>
              ) : (
                <span className="text-ink-muted">An organisation no longer in the portfolio</span>
              ),
          },
          { key: 'status', header: 'Status', cell: (m) => <GroupStatusBadge status={m.status} /> },
          {
            key: 'actions',
            header: <span className="sr-only">Actions</span>,
            align: 'right',
            cell: (m) =>
              manages && (m.status === 'invited' || m.status === 'active') ? (
                <RemoveGroupMemberForm
                  groupId={group.id}
                  memberOrgId={m.orgId}
                  label={m.status === 'invited' ? 'Withdraw' : 'Remove'}
                  confirm={`Remove ${m.name || 'this organisation'} from ${group.name}?`}
                />
              ) : null,
          },
        ]}
      />
      {manages ? <InviteGroupMemberForm groupId={group.id} groupName={group.name} /> : null}
    </Panel>
  );
}

function JoinedGroup({
  group,
  manages,
  ownOrgId,
}: {
  group: GroupForOrganisation;
  manages: boolean;
  ownOrgId: string;
}) {
  return (
    <Panel className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold text-ink" data-user-content>
            {group.name}
          </h3>
          {group.status ? <GroupStatusBadge status={group.status} /> : null}
        </div>
        <p className="text-sm text-ink-muted">
          {kindLabel(group.kind)} run by <span data-user-content>{group.ownerName}</span>
        </p>
      </div>
      {manages && group.status === 'invited' ? (
        <RespondToGroupForm groupId={group.id} groupName={group.name} />
      ) : null}
      {manages && group.status === 'active' ? (
        <RemoveGroupMemberForm
          groupId={group.id}
          memberOrgId={ownOrgId}
          label="Leave"
          confirm={`Leave ${group.name}? Repositories shared with it will no longer be available to you.`}
        />
      ) : null}
    </Panel>
  );
}

export async function PortfoliosScreen() {
  const { actor, organisation } = await requireOrganisation('/settings/portfolios');
  const groups = await orNotFound(
    listGroups(appDatabase(), actor, { organizationId: actor.orgId }),
  );
  const manages = managesPeople(organisation.role);
  const owned = groups.filter((g) => g.owned);
  const joined = groups.filter((g) => !g.owned);
  return (
    <>
      <PageHeader title={TERMS.group.plural} description={TERMS.group.explanation} />
      <SettingsTabs current="groups" />
      <div className="space-y-8">
        <Section
          title="Invitations and memberships"
          description="Portfolios other organisations have invited you to. Nothing is shared with you until you accept."
        >
          {joined.length === 0 ? (
            <EmptyState title="No invitations" />
          ) : (
            <div className="space-y-3">
              {joined.map((g) => (
                <JoinedGroup key={g.id} group={g} manages={manages} ownOrgId={actor.orgId} />
              ))}
            </div>
          )}
        </Section>
        <Section
          title={`${TERMS.group.plural} you run`}
          description="Invite organisations by their address. They join only when they accept."
        >
          {owned.length === 0 ? (
            <EmptyState title="You do not run any portfolios yet" />
          ) : (
            <div className="space-y-3">
              {owned.map((g) => (
                <OwnedGroup key={g.id} group={g} manages={manages} />
              ))}
            </div>
          )}
        </Section>
        {manages ? (
          <Section title="Create a portfolio">
            <Panel>
              <CreateGroupForm />
            </Panel>
          </Section>
        ) : null}
      </div>
    </>
  );
}
