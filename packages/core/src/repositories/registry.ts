/**
 * The type registry for a repository call. Types, units and industries are data, so the registry is
 * read in every transaction; but building it compiles every entry check again. Here a fingerprint
 * of exactly the rows loadRegistryInTransaction reads is taken first (one small query), and the
 * registry built for that fingerprint is reused. A new type version, unit or industry, or any
 * change to one, changes the fingerprint, so it is used at once with no restart.
 */
import { sql } from 'drizzle-orm';
import type { Transaction } from '@playbook/db';
import { loadRegistryInTransaction, type TypeRegistry } from '@playbook/ontology';

const MAX_CACHED = 8;
const cache = new Map<string, TypeRegistry>();

async function fingerprint(tx: Transaction): Promise<string> {
  const result = await tx.execute<{ fingerprint: string }>(sql`
    select concat_ws(':',
      (select md5(coalesce(string_agg(definition::text, ',' order by id, version), ''))
         from public.entry_types),
      (select md5(coalesce(string_agg(concat_ws('|', code, dimension, label, symbol), ',' order by code), ''))
         from public.units),
      (select md5(coalesce(string_agg(concat_ws('|', id, label, description), ',' order by id), ''))
         from public.unit_dimensions),
      (select md5(coalesce(string_agg(concat_ws('|', code, label, parent_code, description), ',' order by code), ''))
         from public.industries)
    ) as fingerprint`);
  return result.rows[0]!.fingerprint;
}

/** The registry as stored now, read in the caller's transaction. */
export async function registryFor(tx: Transaction): Promise<TypeRegistry> {
  const key = await fingerprint(tx);
  const cached = cache.get(key);
  if (cached) return cached;
  const registry = await loadRegistryInTransaction(tx);
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(key, registry);
  return registry;
}
