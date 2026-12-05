import { createHmac } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const apply = process.argv.includes('--apply');
const url = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hashSecret = process.env.HWID_HASH_SECRET;

if (!url || !serviceRoleKey || !hashSecret) {
  console.error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and HWID_HASH_SECRET.');
  process.exit(1);
}

const client = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function hashHwid(value) {
  return createHmac('sha256', hashSecret)
    .update(value.trim().normalize('NFKC'), 'utf8')
    .digest('hex');
}

async function fetchAll(table, columns, keyColumn, filterColumn) {
  const rows = [];
  let lastValue = '';
  while (true) {
    let query = client.from(table).select(columns).order(keyColumn).limit(200);
    if (lastValue) query = query.gt(keyColumn, lastValue);
    if (filterColumn) query = query.not(filterColumn, 'is', null);
    const { data, error } = await query;
    if (error) throw new Error(`Unable to read ${table}.`);
    if (!data?.length) break;
    rows.push(...data);
    lastValue = data[data.length - 1][keyColumn];
  }
  return rows;
}

async function run() {
  const licenses = await fetchAll('licenses', 'id,key,hwid', 'key', 'hwid');
  const mappings = licenses.map((license) => {
    const normalized = license.hwid.trim().normalize('NFKC');
    if (normalized.length < 8 || normalized.length > 256) {
      throw new Error('A stored HWID is outside the supported length; no raw values were printed.');
    }
    return {
      id: license.id,
      key: license.key,
      rawHwid: license.hwid,
      hwidHash: hashHwid(license.hwid),
    };
  });

  const entitlementKeys = mappings.map((mapping) => mapping.key);
  for (let start = 0; start < mappings.length; start += 100) {
    const batch = mappings.slice(start, start + 100);
    const payload = batch.map(({ id, hwidHash }) => ({
      license_id: id,
      hwid_hash: hwidHash,
    }));
    if (apply && payload.length) {
      const { error } = await client.from('license_hwid')
        .upsert(payload, { onConflict: 'license_id,hwid_hash', ignoreDuplicates: true });
      if (error) throw new Error('Unable to write device mappings.');
    }
    if (apply && batch.length) {
      const { data, error } = await client.from('license_hwid')
        .select('license_id,hwid_hash')
        .in('license_id', batch.map((mapping) => mapping.id));
      if (error) throw new Error('Unable to verify device mappings.');
      const verified = new Set((data ?? []).map((row) => `${row.license_id}:${row.hwid_hash}`));
      if (batch.some((mapping) => !verified.has(`${mapping.id}:${mapping.hwidHash}`))) {
        throw new Error('A device mapping could not be verified; raw HWIDs were not cleared.');
      }
    }
  }

  for (const mapping of mappings) {
    if (!apply) continue;
    const { data: entitlement, error: entitlementReadError } = await client.from('trial_entitlements')
      .select('hwid_hash')
      .eq('license_key', mapping.key)
      .maybeSingle();
    if (entitlementReadError) throw new Error('Unable to read trial entitlement.');
    if (entitlement && entitlement.hwid_hash !== mapping.hwidHash) {
      const { error } = await client.from('trial_entitlements')
        .update({ hwid_hash: mapping.hwidHash })
        .eq('license_key', mapping.key);
      if (error) throw new Error('Unable to migrate trial entitlement.');
    }
    const { error: claimUpdateError } = await client.from('share_claims')
      .update({ claimer_hwid_hash: mapping.hwidHash })
      .eq('claimer_license_key', mapping.key);
    if (claimUpdateError) throw new Error('Unable to migrate share claim hashes.');
    const { error: ownerUpdateError } = await client.from('share_links')
      .update({ owner_hwid_hash: mapping.hwidHash })
      .eq('owner_license_key', mapping.key);
    if (ownerUpdateError) throw new Error('Unable to migrate share owner hashes.');
  }

  if (apply) {
    for (const mapping of mappings) {
      const { data, error } = await client.from('licenses')
        .update({ hwid: null })
        .eq('id', mapping.id)
        .eq('hwid', mapping.rawHwid)
        .select('id')
        .maybeSingle();
      if (error || !data) throw new Error('Unable to clear a migrated raw HWID.');
    }
    const { count, error } = await client.from('licenses')
      .select('id', { count: 'exact', head: true })
      .not('hwid', 'is', null);
    if (error || count !== 0) throw new Error('Raw HWID cleanup verification failed.');
  }

  console.log(`${apply ? 'Migrated' : 'Would migrate'} ${mappings.length} device bindings.`);
  if (!apply) console.log('Re-run with --apply to write HMAC mappings and clear raw HWIDs.');
  if (apply) console.log(`Checked ${entitlementKeys.length} trial license records.`);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Backfill failed.');
  process.exitCode = 1;
});
