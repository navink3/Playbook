-- Unknown access tokens, counted (security review S-10). Core (packages/core/src/tokens/resolve.ts)
-- counts the well-formed tokens that match nothing, per network address, for a minute, and then
-- records them as one platform-level audit row with the count and the address, instead of one row
-- per request. The guards are those of rls_audit_unknown_token (0001-helpers.sql): only while
-- resolving a token, only for a hash that is truly unknown (the minute's first), and a fixed row:
-- the system actor token-resolver, token.use, denied, with the reason, the first secret's
-- recognisable prefix, the count and the address (or "unknown"). hub_app can write no other row.
-- Applied on every migration run, so it is idempotent.

CREATE OR REPLACE FUNCTION public.rls_audit_unknown_tokens(
  secret_hash text, secret_prefix text, attempts integer, client_address text)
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
  IF attempts IS NULL OR attempts < 1 OR attempts > 100000000 THEN
    RAISE EXCEPTION 'Not a count of attempts.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF client_address IS NULL
     OR (client_address <> 'unknown' AND client_address !~ '^[0-9a-f.:]{2,45}$') THEN
    RAISE EXCEPTION 'Not a network address.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM public.access_tokens t WHERE t.token_hash = secret_hash) THEN
    RAISE EXCEPTION 'This token is known; record it in its organisation.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.audit_log
    (org_id, actor_kind, actor_id, action, resource_kind, resource_id, result, details)
  VALUES
    (NULL, 'system', 'token-resolver', 'token.use', 'token', NULL, 'denied',
     jsonb_build_object('reason', 'unknown', 'prefix', secret_prefix, 'count', attempts,
                        'address', client_address));
END
$$;

-- Owned by hub_rls and callable only by the roles that evaluate policies, like every helper.
ALTER FUNCTION public.rls_audit_unknown_tokens(text, text, integer, text) OWNER TO hub_rls;
REVOKE ALL ON FUNCTION public.rls_audit_unknown_tokens(text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rls_audit_unknown_tokens(text, text, integer, text)
  TO hub_app, hub_owner;
