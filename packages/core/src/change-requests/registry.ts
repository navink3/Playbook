/**
 * The type registry for a change request call, read in the caller's transaction (types are data,
 * rule 3). Building a registry compiles every entry check, so the one built for a fingerprint of
 * the rows loadRegistryInTransaction reads is reused; any change to a type, unit or industry
 * changes the fingerprint and is used at once. The same approach as core/repositories, which does
 * not export its cache.
 */
import { sql } from 'drizzle-orm';
import type { Transaction } from '@hub/db';
import { loadRegistryInTransaction, type TypeRegistry } from '@hub/ontology';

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

/** The registry as stored now. */
export async function registryIn(tx: Transaction): Promise<TypeRegistry> {
  const key = await fingerprint(tx);
  const cached = cache.get(key);
  if (cached) return cached;
  const registry = await loadRegistryInTransaction(tx);
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(key, registry);
  return registry;
}
