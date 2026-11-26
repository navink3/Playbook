-- WP-01 row-level security helpers. Idempotent: applied on every migration run, after grants.sql.
--
-- Every function is owned by hub_rls (which bypasses row-level security, so policies can read
-- membership without recursion), is SECURITY DEFINER with a fixed search_path, and qualifies every
-- name. Policies call them as hub_app.
--
-- The session settings come from withActor, withCrossOrg and withTokenResolution
-- (packages/db/src/client). hub.org_id is never trusted on its own: rls_org_id() returns it only
-- after checking membership (users), the agent account and the person it acts for (agents), or
-- that the organisation exists (system actors, which only platform code creates).

SET ROLE hub_rls;

-- ------------------------------------------------------------------ session settings

-- A session setting, or null when it is unset or empty.
CREATE OR REPLACE FUNCTION public.rls_setting(setting_name text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT nullif(current_setting(setting_name, true), '') $$;

CREATE OR REPLACE FUNCTION public.rls_actor_kind() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.rls_setting('hub.actor_kind') $$;

CREATE OR REPLACE FUNCTION public.rls_actor_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.rls_setting('hub.actor_id') $$;

CREATE OR REPLACE FUNCTION public.rls_cross_org_operation() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.rls_setting('hub.cross_org_op') $$;

CREATE OR REPLACE FUNCTION public.rls_cross_org_target() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.rls_setting('hub.cross_org_target') $$;

-- ------------------------------------------------------------------ who is acting

-- Whether a person belongs to an organisation.
CREATE OR REPLACE FUNCTION public.rls_user_is_member(target_org text, person text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT target_org IS NOT NULL AND person IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.member m WHERE m.organization_id = target_org AND m.user_id = person
  )
$$;

-- The organisation the actor is verifiably acting in, or null. Every policy starts here.
CREATE OR REPLACE FUNCTION public.rls_org_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE public.rls_actor_kind()
    WHEN 'user' THEN
      CASE WHEN public.rls_user_is_member(public.rls_setting('hub.org_id'), public.rls_actor_id())
        THEN public.rls_setting('hub.org_id') END
    WHEN 'agent' THEN
      CASE WHEN EXISTS (
          SELECT 1 FROM public.agent_accounts a
          WHERE a.id = public.rls_actor_id()
            AND a.org_id = public.rls_setting('hub.org_id')
            AND a.disabled_at IS NULL
        )
        AND public.rls_user_is_member(public.rls_setting('hub.org_id'), public.rls_setting('hub.on_behalf_of'))
        THEN public.rls_setting('hub.org_id') END
    WHEN 'system' THEN
      (SELECT o.id FROM public.organization o WHERE o.id = public.rls_setting('hub.org_id'))
  END
$$;

-- The person behind the actor: the user, or the person an agent acts for. Null for system actors.
CREATE OR REPLACE FUNCTION public.rls_person_id() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN public.rls_org_id() IS NULL THEN NULL
    WHEN public.rls_actor_kind() = 'user' THEN public.rls_actor_id()
    WHEN public.rls_actor_kind() = 'agent' THEN public.rls_setting('hub.on_behalf_of')
  END
$$;

-- Whether the actor is verifiably a member of this organisation (acting in it).
CREATE OR REPLACE FUNCTION public.rls_is_member(target_org text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT target_org IS NOT NULL AND target_org = public.rls_org_id() $$;

-- Whether the actor's (verified) organisation is an operator.
CREATE OR REPLACE FUNCTION public.rls_is_operator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_platform p
    WHERE p.org_id = public.rls_org_id() AND p.is_operator
  )
$$;

-- ------------------------------------------------------------------ groups

CREATE OR REPLACE FUNCTION public.rls_group_owner(target_group text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT g.owner_org_id FROM public.groups g WHERE g.id = target_group $$;

-- An organisation with a group_members row in any status but removed.
CREATE OR REPLACE FUNCTION public.rls_is_group_member(target_group text, target_org text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members m
    WHERE m.group_id = target_group AND m.org_id = target_org AND m.status <> 'removed'
  )
$$;

CREATE OR REPLACE FUNCTION public.rls_is_active_group_member(target_group text, target_org text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members m
    WHERE m.group_id = target_group AND m.org_id = target_org AND m.status = 'active'
  )
$$;

-- ------------------------------------------------------------------ repositories

CREATE OR REPLACE FUNCTION public.rls_repository_org(target_repository text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT r.org_id FROM public.repositories r WHERE r.id = target_repository $$;

-- C7 visibility: the owning organisation always; outside it, a public repository for every
-- verified actor, a shared one for the organisations it is shared with and, for portfolios, the
-- portfolio's owner and its active members (C7 shared-with-groups).
-- The Company Brain and repositories that have held company-private entries never leave the
-- organisation, whatever their visibility column says. Nor do the repositories of a publisher an
-- operator has suspended (WP-35): they are hidden everywhere outside their organisation until the
-- suspension is lifted, while forks already made keep their last version.
CREATE OR REPLACE FUNCTION public.rls_can_see_repository(target_repository text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH me AS (SELECT public.rls_org_id() AS org)
  SELECT EXISTS (
    SELECT 1 FROM public.repositories r, me
    WHERE r.id = target_repository AND me.org IS NOT NULL AND (
      r.org_id = me.org
      OR (
        r.kind <> 'brain' AND NOT r.contains_private_class
        AND NOT EXISTS (
          SELECT 1 FROM public.organization_platform p
          WHERE p.org_id = r.org_id AND p.publisher_status = 'suspended'
        )
        AND (
          r.visibility = 'public'
          OR (r.visibility = 'shared' AND EXISTS (
            SELECT 1 FROM public.repository_shares s
            WHERE s.repository_id = r.id AND (
              (s.grantee_kind = 'organisation' AND s.grantee_id = me.org)
              OR (s.grantee_kind = 'group'
                  AND (public.rls_is_active_group_member(s.grantee_id, me.org)
                       OR public.rls_group_owner(s.grantee_id) = me.org))
            )
          ))
        )
      )
    )
  )
$$;

-- Whether the actor can read the published (released) content of a repository: it can see the
-- repository and the repository has at least one release.
CREATE OR REPLACE FUNCTION public.rls_can_read_published(target_repository text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.rls_can_see_repository(target_repository) AND EXISTS (
    SELECT 1 FROM public.releases rel WHERE rel.repository_id = target_repository
  )
$$;

-- The number of forks of a repository the actor can see (change request 019). Reveals a count
-- only, never who forked; 0 for a repository the actor cannot see. Called by the library.
CREATE OR REPLACE FUNCTION public.rls_fork_count(target_repository text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN public.rls_can_see_repository(target_repository)
    THEN (SELECT count(*)::int FROM public.fork_adoptions f
           WHERE f.source_repository_id = target_repository)
    ELSE 0 END
$$;

-- ------------------------------------------------------------------ ratings and reviews (CR 046)

-- Whether a repository is the actor's organisation's own fork of another: the right to review it.
CREATE OR REPLACE FUNCTION public.rls_is_own_fork_of(target_fork text, target_source text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.repositories f
    WHERE f.id = target_fork AND f.org_id = public.rls_org_id()
      AND f.fork_of_repository_id = target_source
  )
$$;

-- Whether an operator has hidden a review. Reveals nothing else: not who, when or why.
CREATE OR REPLACE FUNCTION public.rls_review_hidden(target_review text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.playbook_review_moderation m WHERE m.review_id = target_review
  )
$$;

-- The playbook a review is about, for the policy on its publisher's reply.
CREATE OR REPLACE FUNCTION public.rls_review_repository(target_review text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT r.repository_id FROM public.playbook_reviews r WHERE r.id = target_review $$;

-- The company that wrote a review, for the policy on why it was hidden.
CREATE OR REPLACE FUNCTION public.rls_review_org(target_review text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT r.org_id FROM public.playbook_reviews r WHERE r.id = target_review $$;

-- The organisations whose people watch a repository the actor's organisation owns (change
-- request 017). Reveals only which organisations watch, and only to the repository's owner, as
-- fork_adoptions already does for forks. Nothing for anyone else. Called by notifications.
CREATE OR REPLACE FUNCTION public.rls_watching_orgs(target_repository text)
RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT w.org_id FROM public.watches w
  WHERE w.repository_id = target_repository
    AND public.rls_repository_org(target_repository) = public.rls_org_id()
$$;

-- The repositories shared with a group, for the group's owner and its active members only
-- (change request 034 A). repository_shares stays readable only by the sharing organisation; this
-- reveals which repositories a portfolio shares, and only those the actor can see. Nothing for a
-- member that left or was removed, an invited one, or anyone else. Called by the portfolio library.
CREATE OR REPLACE FUNCTION public.rls_group_library(target_group text) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.repository_id FROM public.repository_shares s
  WHERE s.grantee_kind = 'group' AND s.grantee_id = target_group
    AND (public.rls_group_owner(target_group) = public.rls_org_id()
         OR public.rls_is_active_group_member(target_group, public.rls_org_id()))
    AND public.rls_can_see_repository(s.repository_id)
$$;

-- ------------------------------------------------------------------ directory

-- C7 rule 10: an organisation is visible to its own members, to organisations in a group with it
-- (owner or member, any status but removed), and to anyone who can read one of its releases.
CREATE OR REPLACE FUNCTION public.rls_can_see_organization(target_org text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH me AS (SELECT public.rls_org_id() AS org)
  SELECT me.org IS NOT NULL AND target_org IS NOT NULL AND (
    target_org = me.org
    OR EXISTS (
      SELECT 1 FROM public.groups g
      WHERE (g.owner_org_id = me.org OR public.rls_is_group_member(g.id, me.org))
        AND (g.owner_org_id = target_org OR public.rls_is_group_member(g.id, target_org))
    )
    OR EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.org_id = target_org AND public.rls_can_read_published(r.id)
    )
  )
  FROM me
$$;

-- The directory fields of an organisation's settings, its industry and publisher text, wherever
-- the organisation is visible (C7 rule 10) and to operators. The rest of the row, who paused the
-- organisation's automations and when (change request 027), is readable only inside the
-- organisation (security review S-13), so the row itself has the organisation-only rule.
CREATE OR REPLACE FUNCTION public.rls_organization_directory(target_org text)
RETURNS TABLE (industry_code text, publisher_bio text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.industry_code, s.publisher_bio
  FROM public.organization_settings s
  WHERE s.org_id = target_org
    AND (public.rls_can_see_organization(target_org) OR public.rls_is_operator())
$$;

-- ------------------------------------------------------------------ files

-- Whether a file is readable: inside its organisation, or outside once a release of the repository
-- it was published in is readable.
CREATE OR REPLACE FUNCTION public.rls_can_read_file(target_file text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.id = target_file AND (
      public.rls_is_member(f.org_id)
      OR (f.published_in_repository_id IS NOT NULL
          AND public.rls_can_read_published(f.published_in_repository_id))
    )
  )
$$;

CREATE OR REPLACE FUNCTION public.rls_file_org(target_file text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT f.org_id FROM public.files f WHERE f.id = target_file $$;

-- ------------------------------------------------------------------ change requests

CREATE OR REPLACE FUNCTION public.rls_change_request_org(target_change_request text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.org_id FROM public.change_requests c WHERE c.id = target_change_request $$;

CREATE OR REPLACE FUNCTION public.rls_change_request_contributor(target_change_request text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT c.contributor_org_id FROM public.change_requests c WHERE c.id = target_change_request $$;

-- Whether a ref is the contribution/<id> ref of a contribution the actor's organisation made into
-- the given organisation.
CREATE OR REPLACE FUNCTION public.rls_is_own_contribution_ref(target_org text, ref_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.change_requests c
    WHERE ref_name = 'contribution/' || c.id
      AND c.org_id = target_org
      AND c.kind = 'contribution'
      AND c.contributor_org_id = public.rls_org_id()
  )
$$;

-- ------------------------------------------------------------------ shared metrics

CREATE OR REPLACE FUNCTION public.rls_shared_metric_org(target_metric text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT m.org_id FROM public.shared_metrics m WHERE m.id = target_metric $$;

CREATE OR REPLACE FUNCTION public.rls_shared_metric_owner(target_metric text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT m.owner_org_id FROM public.shared_metrics m WHERE m.id = target_metric $$;

CREATE OR REPLACE FUNCTION public.rls_shared_metric_active(target_metric text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shared_metrics m
     WHERE m.id = target_metric AND m.revoked_at IS NULL
       -- Change request 034 B: only while the sharing organisation is still an active member.
       AND public.rls_is_active_group_member(m.group_id, m.org_id)
  )
$$;

-- ------------------------------------------------------------------ cross-organisation writes

-- Whether the named CROSS_ORG_OPERATIONS operation is in progress for a verified actor and the row's
-- organisation is its one target. Which tables and kinds of write each operation may make is decided
-- by which policies call this (0002-policies.sql), mirroring CROSS_ORG_OPERATIONS.
CREATE OR REPLACE FUNCTION public.rls_cross_org_allows(operation text, target_org text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT operation <> 'token.resolve'
    AND public.rls_cross_org_operation() = operation
    AND target_org IS NOT NULL
    AND target_org = public.rls_cross_org_target()
    AND public.rls_org_id() IS NOT NULL
    AND target_org <> public.rls_org_id()
$$;

-- The next change request number of a repository, for inserting a request (change request 011):
-- for the target organisation's own requests, or a contribution under contribution.deliver.
-- Anyone else gets 1 and learns nothing. The caller holds its advisory lock while inserting.
-- Defined here because it calls rls_cross_org_allows.
CREATE OR REPLACE FUNCTION public.rls_next_change_request_number(target_repository text)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(max(c.number), 0) + 1
  FROM public.change_requests c
  WHERE c.target_repository_id = target_repository
    AND (public.rls_repository_org(target_repository) = public.rls_org_id()
         OR public.rls_cross_org_allows('contribution.deliver',
                                        public.rls_repository_org(target_repository)))
$$;

-- Whether this transaction is withTokenResolution: a system actor with no organisation and the
-- token.resolve operation.
CREATE OR REPLACE FUNCTION public.rls_token_resolution() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    public.rls_cross_org_operation() = 'token.resolve'
      AND public.rls_actor_kind() = 'system'
      AND public.rls_setting('hub.org_id') IS NULL
      AND public.rls_cross_org_target() IS NULL,
    false)
$$;

-- Records a refused access token secret that matches no token (change request 018): one
-- platform-level audit row (org_id null, readable by operators only), and nothing else. It works
-- only inside withTokenResolution, only for a hash that is truly unknown, and writes a fixed row:
-- the system actor token-resolver, token.use, denied, with the reason and the secret's
-- recognisable prefix. hub_app holds no other way to write a platform audit row.
CREATE OR REPLACE FUNCTION public.rls_audit_unknown_token(secret_hash text, secret_prefix text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT public.rls_token_resolution() THEN
    RAISE EXCEPTION 'Unknown tokens are recorded only while resolving a token.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF secret_hash IS NULL OR secret_hash !~ '^[0-9a-f]{64}$'
     OR secret_prefix IS NULL OR secret_prefix !~ '^hub_[A-Za-z0-9_-]{8}$' THEN
    RAISE EXCEPTION 'Not a token hash and prefix.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM public.access_tokens t WHERE t.token_hash = secret_hash) THEN
    RAISE EXCEPTION 'This token is known; record it in its organisation.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.audit_log
    (org_id, actor_kind, actor_id, action, resource_kind, resource_id, result, details)
  VALUES
    (NULL, 'system', 'token-resolver', 'token.use', 'token', NULL, 'denied',
     jsonb_build_object('reason', 'unknown', 'prefix', secret_prefix));
END
$$;

-- ------------------------------------------------------------------ operator usage (WP-35)

-- Usage totals for the operator console: for each organisation with any use in the calendar month
-- (UTC) that contains target_month, the number of AI calls, their input and output tokens and
-- cost, and the number of automation runs started (a run stopped before it started is not
-- counted, as for the daily limit). Totals only: never a prompt, purpose, source, model or who made
-- a call. Only operators get rows; anyone else, and a null month, gets none. ai_calls and
-- automation_runs stay readable only inside each organisation.
CREATE OR REPLACE FUNCTION public.rls_usage_totals(target_month date)
RETURNS TABLE (org_id text, month date, ai_calls bigint, input_tokens bigint,
               output_tokens bigint, ai_cost_usd numeric, runs bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH bounds AS (
    SELECT date_trunc('month', target_month::timestamp) AT TIME ZONE 'UTC' AS starts,
           (date_trunc('month', target_month::timestamp) + interval '1 month') AT TIME ZONE 'UTC'
             AS ends
    WHERE target_month IS NOT NULL AND public.rls_is_operator()
  ),
  calls AS (
    SELECT c.org_id, count(*) AS calls, coalesce(sum(c.input_tokens), 0) AS input_tokens,
           coalesce(sum(c.output_tokens), 0) AS output_tokens,
           coalesce(sum(c.cost_usd), 0) AS cost
    FROM public.ai_calls c, bounds b
    WHERE c.created_at >= b.starts AND c.created_at < b.ends
    GROUP BY c.org_id
  ),
  started AS (
    SELECT r.org_id, count(*) AS runs
    FROM public.automation_runs r, bounds b
    WHERE r.created_at >= b.starts AND r.created_at < b.ends
      AND (r.status <> 'cancelled' OR r.started_at IS NOT NULL)
    GROUP BY r.org_id
  )
  SELECT coalesce(calls.org_id, started.org_id),
         date_trunc('month', target_month::timestamp)::date,
         coalesce(calls.calls, 0)::bigint, coalesce(calls.input_tokens, 0)::bigint,
         coalesce(calls.output_tokens, 0)::bigint, coalesce(calls.cost, 0)::numeric,
         coalesce(started.runs, 0)::bigint
  FROM calls FULL OUTER JOIN started ON started.org_id = calls.org_id
  ORDER BY 1
$$;

RESET ROLE;

-- rls_audit_unknown_token is the one helper that writes: it may add rows to the audit log, and
-- nothing else (the audit log's triggers refuse every change to a row once written).
GRANT INSERT ON public.audit_log TO hub_rls;
GRANT USAGE ON SEQUENCE public.audit_log_id_seq TO hub_rls;

-- Only the roles that evaluate policies may call the helpers.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE 'rls\_%'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO hub_rls', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hub_app, hub_owner', f);
  END LOOP;
END
$$;
