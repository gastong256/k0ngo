//// Profile-bound wire ABI for new policies. The v1 handlers retain their own ABI.

use aiken/cbor
use aiken/crypto
use aiken/interval.{Interval}
use aiken/primitive/bytearray
use cardano/address.{Address}
use k0ngo/types.{RiskConfig, Terms, max_int, shelley_ms}
use k0ngo/windows.{fits}
use k0ngo/wire.{preprod_genesis, valid_payee, valid_terms}

pub const preprod_point =
  #"c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574"

pub type Deployment {
  version: Int,
  profile: Int,
  template_hash: ByteArray,
  settings_policy: ByteArray,
  attestor_key: ByteArray,
  settlement_genesis: ByteArray,
  settlement_origin_ms: Int,
  settlement_checkpoint_hash: ByteArray,
  covered_reset: ByteArray,
  system_start_ms: Int,
  checkpoint_slot: Int,
  checkpoint_hash: ByteArray,
  fee_address: Address,
}

pub type Event {
  version: Int,
  profile: Int,
  deployment_id: ByteArray,
  settlement_genesis: ByteArray,
  covered_reset: ByteArray,
  pool: ByteArray,
  epoch: Int,
  first_slot: Int,
  end_exclusive: Int,
  vrf_key_hash: ByteArray,
  context_digest: ByteArray,
  evidence_digest: ByteArray,
  anchor_hash: ByteArray,
  verifier_version: Int,
  attestor_key: ByteArray,
  result: Int,
}

pub type SpendAction {
  Accept
  Cancel
  Claim { event: Event, signature: ByteArray }
  Expire
}

pub fn valid_deployment(raw: Data) -> Bool {
  if raw is Deployment {
    and {
      raw.version == 2,
      bytearray.length(raw.template_hash) == 28,
      bytearray.length(raw.settings_policy) == 28,
      bytearray.length(raw.attestor_key) == 32,
      bytearray.length(raw.covered_reset) == 32,
      raw.system_start_ms >= shelley_ms,
      raw.system_start_ms <= max_int,
      raw.checkpoint_slot >= 0,
      raw.checkpoint_slot <= max_int,
      bytearray.length(raw.checkpoint_hash) == 32,
      valid_payee(raw.fee_address),
      when raw.profile is {
        1 -> and {
            bytearray.length(raw.settlement_genesis) == 32,
            raw.settlement_genesis != preprod_genesis,
            bytearray.length(raw.settlement_checkpoint_hash) == 32,
            raw.settlement_checkpoint_hash != preprod_point,
            raw.settlement_origin_ms >= shelley_ms,
            raw.settlement_origin_ms <= max_int,
            raw.settlement_origin_ms % 1000 == 0,
          }
        2 -> and {
            raw.settlement_genesis == preprod_genesis,
            raw.settlement_checkpoint_hash == preprod_point,
            raw.settlement_origin_ms == shelley_ms,
          }
        _ -> False
      },
    }
  } else {
    False
  }
}

pub fn deployment_id(d: Deployment) -> ByteArray {
  bytearray.concat("K0NGO/DEPLOY/2", cbor.serialise(d)) |> crypto.sha2_256
}

pub fn event_message(e: Event) -> ByteArray {
  bytearray.concat("K0NGO/EVENT/2", cbor.serialise(e))
}

fn typed_terms(raw: Data) -> Bool {
  if raw is Terms {
    valid_terms(raw)
  } else {
    False
  }
}

fn typed_event(raw: Data) -> Bool {
  if raw is Event {
    True
  } else {
    False
  }
}

pub fn qualifies_zero(
  d: Deployment,
  t: Terms,
  e: Event,
  signature: ByteArray,
) -> Bool {
  and {
    valid_deployment(d),
    typed_terms(t),
    typed_event(e),
    e.version == 2,
    e.verifier_version == 2,
    e.result == 0,
    e.profile == d.profile,
    e.deployment_id == deployment_id(d),
    e.deployment_id == t.deployment_id,
    e.settlement_genesis == d.settlement_genesis,
    e.covered_reset == d.covered_reset,
    e.attestor_key == d.attestor_key,
    e.attestor_key == t.attestor_key,
    e.pool == t.pool,
    e.epoch == t.epoch,
    e.first_slot == e.epoch * 600,
    e.end_exclusive == e.first_slot + 600,
    bytearray.length(e.vrf_key_hash) == 32,
    bytearray.length(e.context_digest) == 32,
    bytearray.length(e.evidence_digest) == 32,
    bytearray.length(e.anchor_hash) == 32,
    bytearray.length(signature) == 64,
    crypto.verify_ed25519_signature(d.attestor_key, event_message(e), signature),
  }
}

pub type Windows {
  opens: Int,
  cutoff: Int,
  settlement_cutoff_slot: Int,
  entropy_target_slot: Int,
  claim_from: Int,
  claim_until: Int,
}

pub fn schedule(d: Deployment, epoch: Int) -> Option<Windows> {
  let first = epoch * 600
  let checkpoint = ( d.system_start_ms + d.checkpoint_slot * 100 + 999 ) / 1000 * 1000
  let opens = if checkpoint > d.settlement_origin_ms {
    checkpoint
  } else {
    d.settlement_origin_ms
  }
  let cutoff = ( d.system_start_ms + ( first - 1320 ) * 100 ) / 1000 * 1000
  let claim_from = ( d.system_start_ms + ( first + 600 ) * 100 + 999 ) / 1000 * 1000
  let claim_until = claim_from + if d.profile == 1 {
    900_000
  } else {
    86_400_000
  }
  let origin_slot = if d.profile == 1 {
    0
  } else {
    86400
  }
  if and {
    valid_deployment(d),
    epoch >= 3,
    epoch <= 4_294_967_295,
    opens < cutoff,
    claim_until + 1000 <= max_int,
  } {
    Some(
      Windows {
        opens,
        cutoff,
        claim_from,
        claim_until,
        settlement_cutoff_slot: origin_slot + (
          cutoff - d.settlement_origin_ms
        ) / 1000,
        entropy_target_slot: 86401 + ( cutoff - shelley_ms ) / 1000,
      },
    )
  } else {
    None
  }
}

/// The caller authenticates the unique library Settings NFT before supplying current.
pub fn new_risk(
  d: Deployment,
  t: Terms,
  current: RiskConfig,
  range: Interval,
) -> Bool {
  when schedule(d, t.epoch) is {
    Some(w) -> and {
        typed_terms(t),
        !current.paused,
        current.deployment_id == deployment_id(d),
        t.deployment_id == current.deployment_id,
        current.attestor_key == d.attestor_key,
        t.attestor_key == d.attestor_key,
        t.quote_until_ms % 1000 == 0,
        t.quote_until_ms <= w.cutoff,
        fits(range, w.opens, t.quote_until_ms),
      }
    None -> False
  }
}
