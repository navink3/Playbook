-- WP-01 row-level security policies, one block per table in TABLE_ISOLATION
-- (packages/db/src/schema/index.ts). Idempotent: every policy in the public schema is dropped and
-- recreated on each migration run, so this file is the single statement of them.
--
-- Shorthand used below:
--   me          (SELECT public.rls_org_id()): the verified organisation of the actor, or null.
--   consistent  a row's repository (or parent) belongs to the row's organisation, so no
--               organisation can attach rows to another organisation's repository.
--
-- Read rule "auth" tables (user, session, account, verification) have no row-level security:
-- grants.sql keeps hub_app out of them. Every other table has row-level security ENABLEd and not
-- FORCEd: hub_owner owns the tables and is used only for migrations, platform seeding and test
-- fixtures, never by the product, so it is not subject to the policies. hub_app is subject to them
-- on every table, and owns none. hub_auth bypasses row-level security by role.

-- ------------------------------------------------------------------ start clean

DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ enable

DO $$
DECLARE
  t text;
  everyone text[] := ARRAY['entry_types', 'units', 'unit_dimensions', 'industries',
    'connector_definitions'];
  tenant text[] := ARRAY[
    'organization', 'member', 'invitation', 'organization_settings', 'organization_platform',
    'organization_limits', 'groups', 'group_members', 'agent_accounts', 'access_tokens',
    'repositories', 'repository_shares', 'objects', 'commits', 'refs', 'draft_changes',
    'releases', 'provenance', 'licence_acceptances', 'fork_updates', 'fork_adoptions', 'watches',
    'change_requests', 'reviews', 'review_comments',
    'audit_log', 'files', 'file_texts', 'datasets', 'dataset_versions', 'dataset_rows',
    'connections', 'oauth_states', 'ai_calls',
    'capture_sessions', 'capture_answers', 'capture_materials', 'extraction_proposals',
    'adaptations', 'answer_queries', 'automations', 'automation_runs', 'automation_run_steps',
    'automation_approvals', 'automation_goals', 'reports', 'notifications', 'notification_preferences',
    'shared_metrics', 'shared_metric_values', 'update_recommendations', 'search_documents',
    'playbook_reviews', 'playbook_review_replies', 'playbook_review_moderation'];
BEGIN
  FOREACH t IN ARRAY everyone LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
    -- Platform data: every actor reads it; only operators write it.
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO hub_app USING (true)',
      t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO hub_app
      WITH CHECK ((SELECT public.rls_is_operator()))', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO hub_app
      USING ((SELECT public.rls_is_operator())) WITH CHECK ((SELECT public.rls_is_operator()))',
      t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO hub_app
      USING ((SELECT public.rls_is_operator()))', t || '_delete', t);
  END LOOP;
  FOREACH t IN ARRAY tenant LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ plain organisation tables
-- Read and write rule "org" on org_id. Where the row hangs off a repository, the repository must
-- belong to the same organisation.

DO $$
DECLARE
  spec text[];
  t text;
  consistent text;
  specs text[][] := ARRAY[
    ARRAY['licence_acceptances', NULL],
    ARRAY['datasets', NULL],
    ARRAY['dataset_versions', NULL],
    ARRAY['dataset_rows', NULL],
    ARRAY['connections', NULL],
    ARRAY['oauth_states', NULL],
    ARRAY['ai_calls', NULL],
    ARRAY['capture_sessions', 'repository_id'],
    ARRAY['capture_answers', NULL],
    ARRAY['capture_materials', NULL],
    ARRAY['extraction_proposals', NULL],
    ARRAY['adaptations', 'fork_repository_id'],
    ARRAY['answer_queries', NULL],
    ARRAY['automations', 'repository_id'],
    ARRAY['automation_runs', NULL],
    ARRAY['automation_run_steps', NULL],
    ARRAY['automation_approvals', NULL],
    ARRAY['automation_goals', NULL],
    ARRAY['reports', NULL],
    ARRAY['agent_accounts', NULL],
    ARRAY['access_tokens', NULL],
    ARRAY['repository_shares', 'repository_id'],
    ARRAY['draft_changes', 'repository_id'],
    ARRAY['fork_updates', 'fork_repository_id']];
BEGIN
  FOREACH spec SLICE 1 IN ARRAY specs LOOP
    t := spec[1];
    consistent := CASE WHEN spec[2] IS NULL THEN 'true'
      ELSE format('public.rls_repository_org(%I) = org_id', spec[2]) END;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO hub_app
      USING (org_id = (SELECT public.rls_org_id()))', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO hub_app
      WITH CHECK (org_id = (SELECT public.rls_org_id()) AND %s)', t || '_insert', t, consistent);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO hub_app
      USING (org_id = (SELECT public.rls_org_id()))
      WITH CHECK (org_id = (SELECT public.rls_org_id()) AND %s)', t || '_update', t, consistent);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO hub_app
      USING (org_id = (SELECT public.rls_org_id()))', t || '_delete', t);
  END LOOP;
END
$$;

-- ------------------------------------------------------------------ people and organisations

-- organization: directory read; written only by the sign-in library (hub_auth). Operators read
-- every organisation so they can curate publishers and set limits.
CREATE POLICY organization_select ON public.organization FOR SELECT TO hub_app
  USING (public.rls_can_see_organization(id) OR (SELECT public.rls_is_operator()));

-- member and invitation: read by the organisation; written only by the sign-in library.
CREATE POLICY member_select ON public.member FOR SELECT TO hub_app
  USING (organization_id = (SELECT public.rls_org_id()));
CREATE POLICY invitation_select ON public.invitation FOR SELECT TO hub_app
  USING (organization_id = (SELECT public.rls_org_id()));

-- organization_settings: read and written by the organisation only, since the row holds who
-- paused its automations and when (S-13). Its directory fields (industry, publisher text) are
-- read elsewhere through rls_organization_directory, under the directory rule.
CREATE POLICY organization_settings_select ON public.organization_settings FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY organization_settings_insert ON public.organization_settings FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id()));
CREATE POLICY organization_settings_update ON public.organization_settings FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id())) WITH CHECK (org_id = (SELECT public.rls_org_id()));
CREATE POLICY organization_settings_delete ON public.organization_settings FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- organization_platform: directory read; only operators write, and no organisation (an operator
-- included) changes its own row.
CREATE POLICY organization_platform_select ON public.organization_platform FOR SELECT TO hub_app
  USING (public.rls_can_see_organization(org_id) OR (SELECT public.rls_is_operator()));
CREATE POLICY organization_platform_insert ON public.organization_platform FOR INSERT TO hub_app
  WITH CHECK ((SELECT public.rls_is_operator()) AND org_id <> (SELECT public.rls_org_id()));
CREATE POLICY organization_platform_update ON public.organization_platform FOR UPDATE TO hub_app
  USING ((SELECT public.rls_is_operator()) AND org_id <> (SELECT public.rls_org_id()))
  WITH CHECK ((SELECT public.rls_is_operator()) AND org_id <> (SELECT public.rls_org_id()));
CREATE POLICY organization_platform_delete ON public.organization_platform FOR DELETE TO hub_app
  USING ((SELECT public.rls_is_operator()) AND org_id <> (SELECT public.rls_org_id()));

-- organization_limits: read by the organisation (and operators, who set them); operators write.
CREATE POLICY organization_limits_select ON public.organization_limits FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) OR (SELECT public.rls_is_operator()));
CREATE POLICY organization_limits_insert ON public.organization_limits FOR INSERT TO hub_app
  WITH CHECK ((SELECT public.rls_is_operator()));
CREATE POLICY organization_limits_update ON public.organization_limits FOR UPDATE TO hub_app
  USING ((SELECT public.rls_is_operator())) WITH CHECK ((SELECT public.rls_is_operator()));
CREATE POLICY organization_limits_delete ON public.organization_limits FOR DELETE TO hub_app
  USING ((SELECT public.rls_is_operator()));

-- groups: the owner, and organisations with a group_members row that is not removed.
CREATE POLICY groups_select ON public.groups FOR SELECT TO hub_app
  USING (owner_org_id = (SELECT public.rls_org_id())
    OR public.rls_is_group_member(id, (SELECT public.rls_org_id())));
CREATE POLICY groups_insert ON public.groups FOR INSERT TO hub_app
  WITH CHECK (owner_org_id = (SELECT public.rls_org_id()));
CREATE POLICY groups_update ON public.groups FOR UPDATE TO hub_app
  USING (owner_org_id = (SELECT public.rls_org_id()))
  WITH CHECK (owner_org_id = (SELECT public.rls_org_id()));
CREATE POLICY groups_delete ON public.groups FOR DELETE TO hub_app
  USING (owner_org_id = (SELECT public.rls_org_id()));

-- group_members: readable by the member organisation and the group owner. Inserted only by the
-- owner through group.invite; the member changes its own status (accept, decline, leave) but cannot
-- rejoin once it has declined, left or been removed.
CREATE POLICY group_members_select ON public.group_members FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR public.rls_group_owner(group_id) = (SELECT public.rls_org_id()));
CREATE POLICY group_members_update ON public.group_members FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) AND status IN ('invited', 'active'))
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND status IN ('active', 'declined', 'left'));
CREATE POLICY group_members_delete ON public.group_members FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY group_members_cross_group_invite_insert ON public.group_members FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('group.invite', org_id)
    AND public.rls_group_owner(group_id) = (SELECT public.rls_org_id())
    AND status = 'invited');
-- The owner removes a member, or invites again an organisation that declined, left or was removed.
DROP POLICY IF EXISTS group_members_cross_group_update_membership ON public.group_members;
CREATE POLICY group_members_cross_group_update_membership ON public.group_members FOR UPDATE TO hub_app
  USING (public.rls_cross_org_allows('group.update-membership', org_id)
    AND public.rls_group_owner(group_id) = (SELECT public.rls_org_id()))
  WITH CHECK (public.rls_cross_org_allows('group.update-membership', org_id)
    AND public.rls_group_owner(group_id) = (SELECT public.rls_org_id())
    AND status IN ('removed', 'invited'));

-- agent_accounts and member are also read, and access_tokens read and updated, while an access
-- token is being resolved (token.resolve), before the request has an organisation.
CREATE POLICY agent_accounts_token_resolve ON public.agent_accounts FOR SELECT TO hub_app
  USING ((SELECT public.rls_token_resolution()));
CREATE POLICY member_token_resolve ON public.member FOR SELECT TO hub_app
  USING ((SELECT public.rls_token_resolution()));
CREATE POLICY access_tokens_token_resolve ON public.access_tokens FOR SELECT TO hub_app
  USING ((SELECT public.rls_token_resolution()));
CREATE POLICY access_tokens_token_resolve_update ON public.access_tokens FOR UPDATE TO hub_app
  USING ((SELECT public.rls_token_resolution())) WITH CHECK ((SELECT public.rls_token_resolution()));

-- ------------------------------------------------------------------ repositories

-- repositories: the row is readable wherever the repository is visible. The organisation writes
-- its own; industry packs belong to operators; the Company Brain and repositories that have held
-- company-private entries stay private.
CREATE POLICY repositories_select ON public.repositories FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) OR public.rls_can_see_repository(id));
CREATE POLICY repositories_insert ON public.repositories FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND (kind <> 'industry' OR (SELECT public.rls_is_operator()))
    AND (kind <> 'brain' OR visibility = 'private')
    AND (NOT contains_private_class OR visibility = 'private'));
CREATE POLICY repositories_update ON public.repositories FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND (kind <> 'industry' OR (SELECT public.rls_is_operator()))
    AND (kind <> 'brain' OR visibility = 'private')
    AND (NOT contains_private_class OR visibility = 'private'));
CREATE POLICY repositories_delete ON public.repositories FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- objects: outside the organisation only published, non-company-private objects of a visible
-- repository. A company-private object is never published.
CREATE POLICY objects_select ON public.objects FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (published AND NOT company_private AND public.rls_can_see_repository(repository_id)));
CREATE POLICY objects_insert ON public.objects FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id
    AND NOT (published AND company_private));
CREATE POLICY objects_update ON public.objects FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id
    AND NOT (published AND company_private));
CREATE POLICY objects_delete ON public.objects FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY objects_cross_contribution_deliver_insert ON public.objects FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(repository_id) = org_id
    AND NOT published AND NOT company_private);

-- commits: outside the organisation only published (release) commits of a visible repository.
CREATE POLICY commits_select ON public.commits FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (published AND public.rls_can_see_repository(repository_id)));
CREATE POLICY commits_insert ON public.commits FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY commits_update ON public.commits FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY commits_delete ON public.commits FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY commits_cross_contribution_deliver_insert ON public.commits FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(repository_id) = org_id
    AND NOT published);

-- refs: never leave the organisation. A contributor delivering a contribution may create and move
-- only the contribution/<id> ref of its own change request (insert the change request first).
CREATE POLICY refs_select ON public.refs FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY refs_insert ON public.refs FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY refs_update ON public.refs FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY refs_delete ON public.refs FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY refs_cross_contribution_deliver_select ON public.refs FOR SELECT TO hub_app
  USING (kind = 'contribution'
    AND public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_is_own_contribution_ref(org_id, name));
CREATE POLICY refs_cross_contribution_deliver_insert ON public.refs FOR INSERT TO hub_app
  WITH CHECK (kind = 'contribution'
    AND public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(repository_id) = org_id
    AND public.rls_is_own_contribution_ref(org_id, name));
CREATE POLICY refs_cross_contribution_deliver_update ON public.refs FOR UPDATE TO hub_app
  USING (kind = 'contribution'
    AND public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_is_own_contribution_ref(org_id, name))
  WITH CHECK (kind = 'contribution'
    AND public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(repository_id) = org_id
    AND public.rls_is_own_contribution_ref(org_id, name));

-- releases: every release row is readable wherever the repository is visible.
CREATE POLICY releases_select ON public.releases FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) OR public.rls_can_see_repository(repository_id));
CREATE POLICY releases_insert ON public.releases FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY releases_update ON public.releases FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY releases_delete ON public.releases FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- provenance: outside the organisation only published rows of a visible repository.
CREATE POLICY provenance_select ON public.provenance FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (published AND public.rls_can_see_repository(repository_id)));
CREATE POLICY provenance_insert ON public.provenance FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY provenance_update ON public.provenance FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY provenance_delete ON public.provenance FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- search_documents: released content only, readable wherever the repository is visible.
CREATE POLICY search_documents_select ON public.search_documents FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) OR public.rls_can_see_repository(repository_id));
CREATE POLICY search_documents_insert ON public.search_documents FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY search_documents_update ON public.search_documents FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(repository_id) = org_id);
CREATE POLICY search_documents_delete ON public.search_documents FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- playbook_reviews (change request 046): the reviewing company reads and writes its own, and only
-- with its own fork of the playbook. Everyone who can see the playbook reads it unless an
-- operator hid it; operators who can see the playbook read hidden ones too.
CREATE POLICY playbook_reviews_select ON public.playbook_reviews FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (public.rls_can_see_repository(repository_id)
        AND ((SELECT public.rls_is_operator()) OR NOT public.rls_review_hidden(id))));
CREATE POLICY playbook_reviews_insert ON public.playbook_reviews FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_is_own_fork_of(fork_repository_id, repository_id));
CREATE POLICY playbook_reviews_update ON public.playbook_reviews FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_is_own_fork_of(fork_repository_id, repository_id));
CREATE POLICY playbook_reviews_delete ON public.playbook_reviews FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- playbook_review_replies: readable wherever its review is; written by the publisher only.
CREATE POLICY playbook_review_replies_select ON public.playbook_review_replies FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR EXISTS (SELECT 1 FROM public.playbook_reviews r WHERE r.id = review_id));
CREATE POLICY playbook_review_replies_insert ON public.playbook_review_replies FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(public.rls_review_repository(review_id)) = org_id);
CREATE POLICY playbook_review_replies_update ON public.playbook_review_replies FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(public.rls_review_repository(review_id)) = org_id);
CREATE POLICY playbook_review_replies_delete ON public.playbook_review_replies FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- playbook_review_moderation: operators read every row and change their own organisation's; the
-- company whose review was hidden reads why.
CREATE POLICY playbook_review_moderation_select ON public.playbook_review_moderation FOR SELECT
  TO hub_app
  USING ((SELECT public.rls_is_operator())
    OR public.rls_review_org(review_id) = (SELECT public.rls_org_id()));
CREATE POLICY playbook_review_moderation_insert ON public.playbook_review_moderation FOR INSERT
  TO hub_app
  WITH CHECK ((SELECT public.rls_is_operator()) AND org_id = (SELECT public.rls_org_id()));
CREATE POLICY playbook_review_moderation_update ON public.playbook_review_moderation FOR UPDATE
  TO hub_app
  USING ((SELECT public.rls_is_operator()) AND org_id = (SELECT public.rls_org_id()))
  WITH CHECK ((SELECT public.rls_is_operator()) AND org_id = (SELECT public.rls_org_id()));
CREATE POLICY playbook_review_moderation_delete ON public.playbook_review_moderation FOR DELETE
  TO hub_app
  USING ((SELECT public.rls_is_operator()) AND org_id = (SELECT public.rls_org_id()));

-- fork_adoptions: written by the forking organisation (fork_org_id) about its own fork of the source
-- owner's (org_id) repository; both read it.
CREATE POLICY fork_adoptions_select ON public.fork_adoptions FOR SELECT TO hub_app
  USING (fork_org_id = (SELECT public.rls_org_id()) OR org_id = (SELECT public.rls_org_id()));
CREATE POLICY fork_adoptions_insert ON public.fork_adoptions FOR INSERT TO hub_app
  WITH CHECK (fork_org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(fork_repository_id) = fork_org_id
    AND public.rls_repository_org(source_repository_id) = org_id);
CREATE POLICY fork_adoptions_update ON public.fork_adoptions FOR UPDATE TO hub_app
  USING (fork_org_id = (SELECT public.rls_org_id()))
  WITH CHECK (fork_org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(fork_repository_id) = fork_org_id
    AND public.rls_repository_org(source_repository_id) = org_id);
CREATE POLICY fork_adoptions_delete ON public.fork_adoptions FOR DELETE TO hub_app
  USING (fork_org_id = (SELECT public.rls_org_id()));

-- watches: the watcher's organisation, on a repository it can see.
CREATE POLICY watches_select ON public.watches FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY watches_insert ON public.watches FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_can_see_repository(repository_id));
CREATE POLICY watches_update ON public.watches FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_can_see_repository(repository_id));
CREATE POLICY watches_delete ON public.watches FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- ------------------------------------------------------------------ review

-- change_requests: the target organisation and, for contributions, the contributor.
CREATE POLICY change_requests_select ON public.change_requests FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR contributor_org_id = (SELECT public.rls_org_id()));
CREATE POLICY change_requests_insert ON public.change_requests FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(target_repository_id) = org_id);
CREATE POLICY change_requests_update ON public.change_requests FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_repository_org(target_repository_id) = org_id);
CREATE POLICY change_requests_delete ON public.change_requests FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY change_requests_cross_contribution_deliver_insert ON public.change_requests
  FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(target_repository_id) = org_id
    AND kind = 'contribution'
    AND contributor_org_id = (SELECT public.rls_org_id()));
CREATE POLICY change_requests_cross_contribution_deliver_update ON public.change_requests
  FOR UPDATE TO hub_app
  USING (public.rls_cross_org_allows('contribution.deliver', org_id)
    AND kind = 'contribution'
    AND contributor_org_id = (SELECT public.rls_org_id()))
  WITH CHECK (public.rls_cross_org_allows('contribution.deliver', org_id)
    AND public.rls_repository_org(target_repository_id) = org_id
    AND kind = 'contribution'
    AND contributor_org_id = (SELECT public.rls_org_id()));

-- reviews: written by the target organisation; contributor_org_id must be the change request's.
CREATE POLICY reviews_select ON public.reviews FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR contributor_org_id = (SELECT public.rls_org_id()));
CREATE POLICY reviews_insert ON public.reviews FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_change_request_org(change_request_id) = org_id
    AND contributor_org_id IS NOT DISTINCT FROM public.rls_change_request_contributor(change_request_id));
CREATE POLICY reviews_update ON public.reviews FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_change_request_org(change_request_id) = org_id
    AND contributor_org_id IS NOT DISTINCT FROM public.rls_change_request_contributor(change_request_id));
CREATE POLICY reviews_delete ON public.reviews FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- review_comments: as reviews; contributors add comments to their own contribution through
-- contribution.comment.
CREATE POLICY review_comments_select ON public.review_comments FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR contributor_org_id = (SELECT public.rls_org_id()));
CREATE POLICY review_comments_insert ON public.review_comments FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_change_request_org(change_request_id) = org_id
    AND contributor_org_id IS NOT DISTINCT FROM public.rls_change_request_contributor(change_request_id));
CREATE POLICY review_comments_update ON public.review_comments FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_change_request_org(change_request_id) = org_id
    AND contributor_org_id IS NOT DISTINCT FROM public.rls_change_request_contributor(change_request_id));
CREATE POLICY review_comments_delete ON public.review_comments FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
CREATE POLICY review_comments_cross_contribution_comment_insert ON public.review_comments
  FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('contribution.comment', org_id)
    AND public.rls_change_request_org(change_request_id) = org_id
    AND contributor_org_id = (SELECT public.rls_org_id())
    AND public.rls_change_request_contributor(change_request_id) = (SELECT public.rls_org_id()));

-- ------------------------------------------------------------------ operations

-- audit_log: append-only (grants.sql revokes UPDATE and DELETE). Rows with a null org_id are
-- platform-level: operators only.
CREATE POLICY audit_log_select ON public.audit_log FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (org_id IS NULL AND (SELECT public.rls_is_operator())));
CREATE POLICY audit_log_insert ON public.audit_log FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    OR (org_id IS NULL AND (SELECT public.rls_is_operator())));

-- files: the organisation, and outside it once a release of the repository the file was published
-- in is readable.
CREATE POLICY files_select ON public.files FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (published_in_repository_id IS NOT NULL
        AND public.rls_can_read_published(published_in_repository_id)));
CREATE POLICY files_insert ON public.files FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND (repository_id IS NULL OR public.rls_repository_org(repository_id) = org_id)
    AND (published_in_repository_id IS NULL
         OR public.rls_repository_org(published_in_repository_id) = org_id));
CREATE POLICY files_update ON public.files FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND (repository_id IS NULL OR public.rls_repository_org(repository_id) = org_id)
    AND (published_in_repository_id IS NULL
         OR public.rls_repository_org(published_in_repository_id) = org_id));
CREATE POLICY files_delete ON public.files FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- file_texts: the same readers as the file.
CREATE POLICY file_texts_select ON public.file_texts FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) OR public.rls_can_read_file(file_id));
CREATE POLICY file_texts_insert ON public.file_texts FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND public.rls_file_org(file_id) = org_id);
CREATE POLICY file_texts_update ON public.file_texts FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND public.rls_file_org(file_id) = org_id);
CREATE POLICY file_texts_delete ON public.file_texts FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- ------------------------------------------------------------------ notifications

-- notifications: the recipient's organisation, and only the recipient (or the person an agent acts
-- for). System actors (delivery of email) read and update every notification in the organisation.
-- A notification is always for a member of its organisation.
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    AND (user_id = (SELECT public.rls_person_id()) OR (SELECT public.rls_actor_kind()) = 'system'));
CREATE POLICY notifications_insert ON public.notifications FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND public.rls_user_is_member(org_id, user_id));
CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    AND (user_id = (SELECT public.rls_person_id()) OR (SELECT public.rls_actor_kind()) = 'system'))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND (user_id = (SELECT public.rls_person_id()) OR (SELECT public.rls_actor_kind()) = 'system'));
CREATE POLICY notifications_delete ON public.notifications FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    AND (user_id = (SELECT public.rls_person_id()) OR (SELECT public.rls_actor_kind()) = 'system'));
CREATE POLICY notifications_cross_notification_deliver_insert ON public.notifications
  FOR INSERT TO hub_app
  WITH CHECK (public.rls_cross_org_allows('notification.deliver', org_id)
    AND public.rls_user_is_member(org_id, user_id));

-- notification_preferences: the person's own, in the organisation. System actors read them to
-- decide what to email.
CREATE POLICY notification_preferences_select ON public.notification_preferences FOR SELECT
  TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    AND (user_id = (SELECT public.rls_person_id()) OR (SELECT public.rls_actor_kind()) = 'system'));
CREATE POLICY notification_preferences_insert ON public.notification_preferences FOR INSERT
  TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND user_id = (SELECT public.rls_person_id()));
CREATE POLICY notification_preferences_update ON public.notification_preferences FOR UPDATE
  TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) AND user_id = (SELECT public.rls_person_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND user_id = (SELECT public.rls_person_id()));
CREATE POLICY notification_preferences_delete ON public.notification_preferences FOR DELETE
  TO hub_app
  USING (org_id = (SELECT public.rls_org_id()) AND user_id = (SELECT public.rls_person_id()));

-- ------------------------------------------------------------------ portfolio

-- shared_metrics: written by the sharing (member) organisation, to its group's owner only; the
-- owner reads it while it is not revoked and the sharing organisation is still an active member
-- (change request 034 B: a company that leaves or is removed stops sharing at once).
CREATE POLICY shared_metrics_select ON public.shared_metrics FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (owner_org_id = (SELECT public.rls_org_id()) AND revoked_at IS NULL
        AND public.rls_is_active_group_member(group_id, org_id)));
CREATE POLICY shared_metrics_insert ON public.shared_metrics FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND owner_org_id = public.rls_group_owner(group_id)
    AND public.rls_is_active_group_member(group_id, org_id));
CREATE POLICY shared_metrics_update ON public.shared_metrics FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND owner_org_id = public.rls_group_owner(group_id));
CREATE POLICY shared_metrics_delete ON public.shared_metrics FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- shared_metric_values: as its shared metric; the owner reads only while the metric is not revoked.
CREATE POLICY shared_metric_values_select ON public.shared_metric_values FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR (owner_org_id = (SELECT public.rls_org_id())
        AND public.rls_shared_metric_active(shared_metric_id)));
CREATE POLICY shared_metric_values_insert ON public.shared_metric_values FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_shared_metric_org(shared_metric_id) = org_id
    AND public.rls_shared_metric_owner(shared_metric_id) = owner_org_id);
CREATE POLICY shared_metric_values_update ON public.shared_metric_values FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id())
    AND public.rls_shared_metric_org(shared_metric_id) = org_id
    AND public.rls_shared_metric_owner(shared_metric_id) = owner_org_id);
CREATE POLICY shared_metric_values_delete ON public.shared_metric_values FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));

-- update_recommendations: written by the group owner (org_id); read by it and active members.
CREATE POLICY update_recommendations_select ON public.update_recommendations FOR SELECT TO hub_app
  USING (org_id = (SELECT public.rls_org_id())
    OR public.rls_is_active_group_member(group_id, (SELECT public.rls_org_id())));
CREATE POLICY update_recommendations_insert ON public.update_recommendations FOR INSERT TO hub_app
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND public.rls_group_owner(group_id) = org_id);
CREATE POLICY update_recommendations_update ON public.update_recommendations FOR UPDATE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()))
  WITH CHECK (org_id = (SELECT public.rls_org_id()) AND public.rls_group_owner(group_id) = org_id);
CREATE POLICY update_recommendations_delete ON public.update_recommendations FOR DELETE TO hub_app
  USING (org_id = (SELECT public.rls_org_id()));
