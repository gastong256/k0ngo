use aiken/cbor
use aiken/crypto
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, Script, VerificationKey}
use k0ngo/types.{Deployment, Event, Terms, max_int, shelley_ms}

pub const preprod_genesis =
  #"162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86"

pub fn valid_payee(address: Address) -> Bool {
  when address.payment_credential is {
    Script(_) -> False
    VerificationKey(key) ->
      bytearray.length(key) == 28 && when address.stake_credential is {
        None -> True
        Some(Inline(VerificationKey(stake))) -> bytearray.length(stake) == 28
        Some(Inline(Script(stake))) -> bytearray.length(stake) == 28
        _ -> False
      }
  }
}

/// Applied parameters originate outside the ledger. Check the full Data shape
/// as well as field values before admitting the deployment to new business.
pub fn valid_deployment(d: Data) -> Bool {
  if d is Deployment {
    and {
      d.version == 1,
      d.settlement_genesis == preprod_genesis,
      bytearray.length(d.settings_policy) == 28,
      bytearray.length(d.covered_reset) == 32,
      d.system_start_ms >= shelley_ms,
      d.system_start_ms <= max_int,
      d.checkpoint_slot >= 0,
      d.checkpoint_slot <= max_int,
      bytearray.length(d.checkpoint_hash) == 32,
      valid_payee(d.fee_address),
    }
  } else {
    False
  }
}

pub fn valid_terms(t: Terms) -> Bool {
  and {
    bytearray.length(t.policy_id) == 28,
    bytearray.length(t.deployment_id) == 32,
    valid_payee(t.provider),
    valid_payee(t.buyer),
    valid_payee(t.beneficiary),
    bytearray.length(t.pool) == 28,
    t.epoch >= 3,
    t.epoch <= 4_294_967_295,
    t.quote_until_ms >= 0,
    t.quote_until_ms <= max_int,
    bytearray.length(t.attestor_key) == 32,
  }
}

pub fn deployment_id(deployment: Deployment) -> ByteArray {
  bytearray.concat("K0NGO/DEPLOY/1", cbor.serialise(deployment))
    |> crypto.sha2_256
}

pub fn event_message(event: Event) -> ByteArray {
  bytearray.concat("K0NGO/EVENT/1", cbor.serialise(event))
}

pub fn well_formed(event: Event) -> Bool {
  and {
    event.version == 1,
    event.verifier_version == 1,
    event.settlement_genesis == preprod_genesis,
    bytearray.length(event.deployment_id) == 32,
    bytearray.length(event.covered_reset) == 32,
    bytearray.length(event.pool) == 28,
    event.epoch >= 3,
    event.epoch <= 4_294_967_295,
    event.first_slot == event.epoch * 600,
    event.end_exclusive == event.first_slot + 600,
    bytearray.length(event.vrf_key_hash) == 32,
    bytearray.length(event.context_digest) == 32,
    bytearray.length(event.evidence_digest) == 32,
    bytearray.length(event.anchor_hash) == 32,
    bytearray.length(event.attestor_key) == 32,
    or {
      event.result == 0,
      event.result == 1,
    },
  }
}

/// The deployment comes from applied script parameters and terms from the
/// authentic Active input. The prospective witness is checked by the attestor.
pub fn qualifies_zero(
  deployment: Deployment,
  terms: Terms,
  event: Event,
  signature: ByteArray,
) -> Bool {
  and {
    well_formed(event),
    event.result == 0,
    event.deployment_id == deployment_id(deployment),
    event.deployment_id == terms.deployment_id,
    event.covered_reset == deployment.covered_reset,
    event.settlement_genesis == deployment.settlement_genesis,
    event.pool == terms.pool,
    event.epoch == terms.epoch,
    event.attestor_key == terms.attestor_key,
    bytearray.length(signature) == 64,
    crypto.verify_ed25519_signature(
      terms.attestor_key,
      event_message(event),
      signature,
    ),
  }
}
