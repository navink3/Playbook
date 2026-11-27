-- Limits on sign-in attempts, emails and API use, kept in the database (security review S-09,
-- change request 047), so they hold across restarts and across several web processes.
-- Idempotent: applied on every migration run.
--
-- The schema hub_limits and everything in it belong to hub_rls, which cannot log in. hub_app and
-- hub_auth may use the schema only to call its functions: they have no grant on any table. Each
-- function is SECURITY DEFINER with a fixed search_path and checks its arguments. Keys are
-- HMAC-SHA-256 hashes made by core (packages/core/src/limits), never emails or addresses.
-- Times are milliseconds since 1970, as core counts them.

CREATE SCHEMA IF NOT EXISTS hub_limits AUTHORIZATION hub_rls;
REVOKE ALL ON SCHEMA hub_limits FROM PUBLIC;

SET ROLE hub_rls;

-- One row per counted attempt (sliding windows: sign-in failures, emails, sign-ups).
CREATE TABLE IF NOT EXISTS hub_limits.hits (
  id bigserial PRIMARY KEY,
  counter text NOT NULL,
  key text NOT NULL,
  -- Groups keys that are cleared together (every address's count for one email).
  scope text,
  at_ms bigint NOT NULL,
  expires_ms bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS hits_key_idx ON hub_limits.hits (counter, key, at_ms);
CREATE INDEX IF NOT EXISTS hits_scope_idx ON hub_limits.hits (counter, scope);
CREATE INDEX IF NOT EXISTS hits_expiry_idx ON hub_limits.hits (expires_ms);

-- One row per counter and key: the current fixed window (API requests, failed token sign-ins,
-- and the sign-in library's own limiter, as Better Auth's rateLimit.customStorage).
CREATE TABLE IF NOT EXISTS hub_limits.windows (
  counter text NOT NULL,
  key text NOT NULL,
  started_ms bigint NOT NULL,
  count integer NOT NULL,
  expires_ms bigint NOT NULL,
  PRIMARY KEY (counter, key)
);
CREATE INDEX IF NOT EXISTS windows_expiry_idx ON hub_limits.windows (expires_ms);

-- An address that signed in to an account, remembered for it until expires_ms.
CREATE TABLE IF NOT EXISTS hub_limits.known_addresses (
  email_key text NOT NULL,
  address_key text NOT NULL,
  last_seen_ms bigint NOT NULL,
  expires_ms bigint NOT NULL,
  PRIMARY KEY (email_key, address_key)
);
CREATE INDEX IF NOT EXISTS known_addresses_expiry_idx ON hub_limits.known_addresses (expires_ms);

-- ------------------------------------------------------------------ argument checks

CREATE OR REPLACE FUNCTION hub_limits.check_args(
  counter text, key text, at_ms bigint, window_ms bigint)
RETURNS void
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  IF counter IS NULL OR counter !~ '^[a-z][a-z0-9-]{0,47}$' THEN
    RAISE EXCEPTION 'Not a limit counter.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF key IS NULL OR key !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Not a limit key.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- From 2001 to 2286, and a window of at most 31 days.
  IF at_ms IS NULL OR at_ms < 1000000000000 OR at_ms > 9999999999999 THEN
    RAISE EXCEPTION 'Not a time.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF window_ms IS NULL OR window_ms < 1 OR window_ms > 2678400000 THEN
    RAISE EXCEPTION 'Not a window.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION hub_limits.lock_key(counter text, key text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('hub_limits:' || counter || ':' || key, 0)) $$;

-- ------------------------------------------------------------------ sliding windows

-- Counts one attempt at at_ms and returns the attempts counted before it that are still inside
-- the window, oldest first. Attempts for one key are counted one after another (a lock), so
-- attempts sent at the same moment each see the ones before.
CREATE OR REPLACE FUNCTION hub_limits.record_hit(
  counter text, key text, scope text, at_ms bigint, window_ms bigint)
RETURNS bigint[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  earlier bigint[];
BEGIN
  PERFORM hub_limits.check_args(counter, key, at_ms, window_ms);
  IF scope IS NOT NULL AND scope !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Not a limit scope.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM hub_limits.lock_key(counter, key);
  DELETE FROM hub_limits.hits h
   WHERE h.counter = record_hit.counter AND h.key = record_hit.key AND h.expires_ms <= at_ms;
  SELECT coalesce(array_agg(h.at_ms ORDER BY h.at_ms, h.id), '{}') INTO earlier
    FROM hub_limits.hits h
   WHERE h.counter = record_hit.counter AND h.key = record_hit.key
     AND h.at_ms > record_hit.at_ms - window_ms;
  INSERT INTO hub_limits.hits (counter, key, scope, at_ms, expires_ms)
  VALUES (counter, key, scope, at_ms, at_ms + window_ms);
  RETURN earlier;
END
$$;

-- The attempts still inside the window at now_ms, oldest first, without counting one.
CREATE OR REPLACE FUNCTION hub_limits.recent_hits(
  counter text, key text, now_ms bigint, window_ms bigint)
RETURNS bigint[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  PERFORM hub_limits.check_args(counter, key, now_ms, window_ms);
  RETURN (SELECT coalesce(array_agg(h.at_ms ORDER BY h.at_ms, h.id), '{}')
            FROM hub_limits.hits h
           WHERE h.counter = recent_hits.counter AND h.key = recent_hits.key
             AND h.at_ms > now_ms - window_ms AND h.at_ms <= now_ms);
END
$$;

-- Takes back one attempt counted at at_ms (one let through that was not a failure).
CREATE OR REPLACE FUNCTION hub_limits.remove_hit(counter text, key text, at_ms bigint)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  PERFORM hub_limits.check_args(counter, key, at_ms, 1);
  DELETE FROM hub_limits.hits h
   WHERE h.id = (SELECT x.id FROM hub_limits.hits x
                  WHERE x.counter = remove_hit.counter AND x.key = remove_hit.key
                    AND x.at_ms = remove_hit.at_ms
                  ORDER BY x.id DESC LIMIT 1);
END
$$;

-- Forgets every attempt counted for one key, or (scope given, key null) for every key in a scope.
CREATE OR REPLACE FUNCTION hub_limits.clear_hits(counter text, key text, scope text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  IF key IS NOT NULL THEN
    PERFORM hub_limits.check_args(counter, key, 1000000000000, 1);
    DELETE FROM hub_limits.hits h WHERE h.counter = clear_hits.counter AND h.key = clear_hits.key;
  ELSIF scope IS NOT NULL AND scope ~ '^[0-9a-f]{64}$' THEN
    PERFORM hub_limits.check_args(counter, scope, 1000000000000, 1);
    DELETE FROM hub_limits.hits h
     WHERE h.counter = clear_hits.counter AND h.scope = clear_hits.scope;
  ELSE
    RAISE EXCEPTION 'Name a key or a scope.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END
$$;

-- ------------------------------------------------------------------ fixed windows

-- Counts one request in the key's current window. Returns 0 when it is allowed, or the
-- milliseconds until the window starts again when the key has used it (nothing is counted).
CREATE OR REPLACE FUNCTION hub_limits.take(
  counter text, key text, max_count integer, window_ms bigint, now_ms bigint)
RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  w hub_limits.windows%ROWTYPE;
BEGIN
  PERFORM hub_limits.check_args(counter, key, now_ms, window_ms);
  IF max_count IS NULL OR max_count < 1 THEN
    RAISE EXCEPTION 'Not a limit.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM hub_limits.lock_key(counter, key);
  SELECT * INTO w FROM hub_limits.windows x WHERE x.counter = take.counter AND x.key = take.key;
  IF NOT FOUND OR now_ms - w.started_ms >= window_ms THEN
    INSERT INTO hub_limits.windows (counter, key, started_ms, count, expires_ms)
    VALUES (counter, key, now_ms, 1, now_ms + window_ms)
    ON CONFLICT ON CONSTRAINT windows_pkey DO UPDATE
      SET started_ms = excluded.started_ms, count = 1, expires_ms = excluded.expires_ms;
    RETURN 0;
  END IF;
  IF w.count >= max_count THEN
    RETURN greatest(1, w.started_ms + window_ms - now_ms);
  END IF;
  UPDATE hub_limits.windows x SET count = x.count + 1
   WHERE x.counter = take.counter AND x.key = take.key;
  RETURN 0;
END
$$;

-- Whether the key has used its current window, without counting: 0, or milliseconds to wait.
CREATE OR REPLACE FUNCTION hub_limits.peek(
  counter text, key text, max_count integer, window_ms bigint, now_ms bigint)
RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  w hub_limits.windows%ROWTYPE;
BEGIN
  PERFORM hub_limits.check_args(counter, key, now_ms, window_ms);
  SELECT * INTO w FROM hub_limits.windows x WHERE x.counter = peek.counter AND x.key = peek.key;
  IF NOT FOUND OR now_ms - w.started_ms >= window_ms OR w.count < max_count THEN
    RETURN 0;
  END IF;
  RETURN greatest(1, w.started_ms + window_ms - now_ms);
END
$$;

-- ------------------------------------------------------------------ known addresses

CREATE OR REPLACE FUNCTION hub_limits.known_address(
  email_key text, address_key text, now_ms bigint)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  PERFORM hub_limits.check_args('known-address', email_key, now_ms, 1);
  PERFORM hub_limits.check_args('known-address', address_key, now_ms, 1);
  RETURN EXISTS (SELECT 1 FROM hub_limits.known_addresses k
                  WHERE k.email_key = known_address.email_key
                    AND k.address_key = known_address.address_key
                    AND k.expires_ms > now_ms);
END
$$;

CREATE OR REPLACE FUNCTION hub_limits.remember_address(
  email_key text, address_key text, now_ms bigint, lifetime_ms bigint)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  PERFORM hub_limits.check_args('known-address', email_key, now_ms, lifetime_ms);
  PERFORM hub_limits.check_args('known-address', address_key, now_ms, lifetime_ms);
  INSERT INTO hub_limits.known_addresses (email_key, address_key, last_seen_ms, expires_ms)
  VALUES (email_key, address_key, now_ms, now_ms + lifetime_ms)
  ON CONFLICT ON CONSTRAINT known_addresses_pkey DO UPDATE
    SET last_seen_ms = excluded.last_seen_ms, expires_ms = excluded.expires_ms;
END
$$;

-- ------------------------------------------------------------------ housekeeping

-- Removes everything that expired at or before now_ms. Returns how many rows went.
CREATE OR REPLACE FUNCTION hub_limits.sweep(now_ms bigint) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
DECLARE
  removed bigint := 0;
  n bigint;
BEGIN
  PERFORM hub_limits.check_args('sweep', repeat('0', 64), now_ms, 1);
  DELETE FROM hub_limits.hits h WHERE h.expires_ms <= now_ms;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;
  DELETE FROM hub_limits.windows w WHERE w.expires_ms <= now_ms;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;
  DELETE FROM hub_limits.known_addresses k WHERE k.expires_ms <= now_ms;
  GET DIAGNOSTICS n = ROW_COUNT; removed := removed + n;
  RETURN removed;
END
$$;

-- Forgets every count. Only in a test database (hub_test_*, hub_e2e_*), never in a real one.
CREATE OR REPLACE FUNCTION hub_limits.reset_for_tests() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  IF current_database() !~ '^hub_(test|e2e)_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'Limits are reset only in a test database.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM hub_limits.hits;
  DELETE FROM hub_limits.windows;
  DELETE FROM hub_limits.known_addresses;
END
$$;

RESET ROLE;

-- Only the functions are reachable, and only by the roles that need them.
REVOKE ALL ON ALL TABLES IN SCHEMA hub_limits FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA hub_limits FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA hub_limits FROM PUBLIC;
GRANT USAGE ON SCHEMA hub_limits TO hub_app, hub_auth;
GRANT EXECUTE ON FUNCTION
  hub_limits.record_hit(text, text, text, bigint, bigint),
  hub_limits.recent_hits(text, text, bigint, bigint),
  hub_limits.remove_hit(text, text, bigint),
  hub_limits.clear_hits(text, text, text),
  hub_limits.take(text, text, integer, bigint, bigint),
  hub_limits.peek(text, text, integer, bigint, bigint),
  hub_limits.known_address(text, text, bigint),
  hub_limits.remember_address(text, text, bigint, bigint),
  hub_limits.sweep(bigint),
  hub_limits.reset_for_tests()
TO hub_app, hub_auth;
