// Fixed receipt fingerprints are supplemental drift checks, never evidence of inclusion.
// Ignore list order for Koios aggregations. Preserve Plutus field order.
import { createHash } from 'node:crypto';
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
}
export function fingerprint(row) {
  const data = canonical(row);
  for (const key of ['inputs','outputs','reference_inputs','collateral_inputs','plutus_contracts']) {
    data[key].sort((a,b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  }
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
