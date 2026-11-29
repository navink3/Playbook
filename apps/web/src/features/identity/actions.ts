'use server';

/**
 * Server actions for the identity screens. Each one resolves the person or actor through
 * @playbook/core, calls one core service, and returns a FormState or redirects. Sign-in cookies are
 * set and cleared by Better Auth's nextCookies plugin inside these actions.
 */
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  confirmEmail,
  acceptInvitation,
  appDatabase,
  changeMemberRole,
  createGroup,
  createOrganization,
  declineInvitation,
  inviteGroupMember,
  inviteMember,
  leaveOrganization,
  removeGroupMember,
  removeMember,
  requestPasswordReset,
  resetPassword,
  respondToGroupInvitation,
  signIn,
  signOut,
  signUp,
  suggestSlug,
  switchOrganization,
  updateOrganization,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import { safeNext, type FormState } from './form-state';
import { currentPerson, requireOrganisation, requirePerson } from './server';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Turns a failure into a FormState. Unexpected failures are logged here and shown plainly. */
function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function succeeded(previous: FormState, done: string): FormState {
  return { done, version: (previous.version ?? 0) + 1 };
}

function refreshEverything(): void {
  revalidatePath('/', 'layout');
}

// ------------------------------------------------------------ signing in and out

/** Where to land after confirming, when the form named somewhere other than the default. */
function landingOf(form: FormData, fallback: string): { next?: string } {
  const next = safeNext(text(form, 'next'), fallback);
  return next === fallback ? {} : { next };
}

export async function signUpAction(previous: FormState, form: FormData): Promise<FormState> {
  let signedIn: boolean;
  try {
    const result = await signUp(
      { name: text(form, 'name'), email: text(form, 'email'), password: text(form, 'password') },
      await headers(),
      landingOf(form, '/organisations/new'),
    );
    signedIn = !result.checkEmail;
  } catch (error) {
    return failed(error);
  }
  // With EMAIL_VERIFICATION required, nobody is signed in yet: the form says to check the email,
  // the same whether or not the address already had an account.
  if (!signedIn) return succeeded(previous, text(form, 'email').trim());
  redirect(safeNext(text(form, 'next'), '/organisations/new'));
}

/** Confirms an email address from its link and the sign-up password, signs the person in and takes them on. */
export async function confirmEmailAction(_previous: FormState, form: FormData): Promise<FormState> {
  let target: string;
  try {
    const result = await confirmEmail(
      { token: text(form, 'token'), password: text(form, 'password') },
      await headers(),
    );
    if (!result.signedIn) target = '/sign-in?confirmed=1';
    else target = safeNext(text(form, 'next'), result.hasOrganisation ? '/' : '/organisations/new');
  } catch (error) {
    return failed(error);
  }
  redirect(target);
}

export async function signInAction(_previous: FormState, form: FormData): Promise<FormState> {
  try {
    await signIn(
      { email: text(form, 'email'), password: text(form, 'password') },
      await headers(),
      landingOf(form, '/'),
    );
  } catch (error) {
    return failed(error);
  }
  redirect(safeNext(text(form, 'next')));
}

export async function signOutAction(): Promise<void> {
  await signOut(await headers());
  redirect('/sign-in');
}

export async function requestPasswordResetAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  try {
    await requestPasswordReset({ email: text(form, 'email') });
  } catch (error) {
    return failed(error);
  }
  return succeeded(
    previous,
    'If an account uses that address, we have sent it a link to choose a new password.',
  );
}

export async function resetPasswordAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  try {
    await resetPassword({ token: text(form, 'token'), password: text(form, 'password') });
  } catch (error) {
    return failed(error);
  }
  redirect('/sign-in?reset=1');
}

// ------------------------------------------------------------ organisations

export async function createOrganisationAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const person = await requirePerson('/organisations/new');
  const db = appDatabase();
  try {
    const industryCode = text(form, 'industryCode');
    const organisation = await createOrganization(
      db,
      { kind: 'user', id: person.userId },
      {
        name: text(form, 'name'),
        slug: text(form, 'slug').trim().toLowerCase() || suggestSlug(text(form, 'name')),
        ...(industryCode ? { industryCode } : {}),
      },
    );
    await switchOrganization(db, person, { organizationId: organisation.id });
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  redirect('/settings');
}

/** Switches the organisation the session works in. Called by the organisation switcher. */
export async function switchOrganisationAction(organizationId: string): Promise<FormState> {
  const person = await currentPerson();
  if (!person) redirect('/sign-in');
  try {
    await switchOrganization(appDatabase(), person, { organizationId });
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  return { done: 'Switched organisation.' };
}

export async function updateOrganisationAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings');
  try {
    await updateOrganization(appDatabase(), actor, {
      organizationId: actor.orgId,
      name: text(form, 'name'),
      industryCode: text(form, 'industryCode'),
      publisherBio: text(form, 'publisherBio'),
    });
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  return succeeded(previous, 'Organisation details saved.');
}

export async function leaveOrganisationAction(
  _previous: FormState,
  _form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings');
  try {
    await leaveOrganization(appDatabase(), actor, { organizationId: actor.orgId });
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  redirect('/');
}

// ------------------------------------------------------------ people

export async function inviteMemberAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/members');
  const email = text(form, 'email').trim();
  try {
    await inviteMember(appDatabase(), actor, {
      organizationId: actor.orgId,
      email,
      role: text(form, 'role'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/members');
  return succeeded(previous, `Invitation sent to ${email}.`);
}

export async function changeRoleAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/members');
  try {
    await changeMemberRole(appDatabase(), actor, {
      organizationId: actor.orgId,
      memberId: text(form, 'memberId'),
      role: text(form, 'role'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/members');
  return succeeded(previous, 'Role changed.');
}

export async function removeMemberAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/members');
  try {
    await removeMember(appDatabase(), actor, {
      organizationId: actor.orgId,
      memberId: text(form, 'memberId'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/members');
  return succeeded(previous, 'Removed from the organisation.');
}

// ------------------------------------------------------------ invitations to join

export async function acceptInvitationAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const invitationId = text(form, 'invitationId');
  const person = await requirePerson(`/invitations/${invitationId}`);
  try {
    await acceptInvitation(
      appDatabase(),
      { kind: 'user', id: person.userId, sessionToken: person.sessionToken },
      { invitationId },
    );
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  redirect('/');
}

export async function declineInvitationAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const invitationId = text(form, 'invitationId');
  const person = await requirePerson(`/invitations/${invitationId}`);
  try {
    await declineInvitation({ kind: 'user', id: person.userId }, { invitationId });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(`/invitations/${invitationId}`);
  return succeeded(previous, 'You declined the invitation.');
}

// ------------------------------------------------------------ portfolios

export async function createGroupAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/portfolios');
  try {
    const description = text(form, 'description').trim();
    await createGroup(appDatabase(), actor, {
      organizationId: actor.orgId,
      kind: text(form, 'kind'),
      name: text(form, 'name'),
      ...(description ? { description } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/portfolios');
  return succeeded(previous, 'Portfolio created.');
}

export async function inviteGroupMemberAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/portfolios');
  try {
    await inviteGroupMember(appDatabase(), actor, {
      groupId: text(form, 'groupId'),
      orgSlug: text(form, 'orgSlug').trim().toLowerCase(),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/portfolios');
  return succeeded(previous, 'Invitation sent.');
}

export async function removeGroupMemberAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/portfolios');
  try {
    await removeGroupMember(appDatabase(), actor, {
      groupId: text(form, 'groupId'),
      memberOrgId: text(form, 'memberOrgId'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/settings/portfolios');
  return succeeded(previous, 'Done.');
}

export async function respondToGroupAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/settings/portfolios');
  const accept = text(form, 'accept') === 'yes';
  try {
    await respondToGroupInvitation(appDatabase(), actor, {
      groupId: text(form, 'groupId'),
      accept,
    });
  } catch (error) {
    return failed(error);
  }
  refreshEverything();
  return succeeded(previous, accept ? 'You joined the portfolio.' : 'You declined the invitation.');
}
