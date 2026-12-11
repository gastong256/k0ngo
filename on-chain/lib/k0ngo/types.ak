//// V1 Plutus Data. Constructor indices and field order are part of the ABI.

use cardano/address.{Address}

pub const max_int = 9_223_372_036_854_775_807

pub const shelley_ms = 1_655_769_600_000

pub const state_token_name = "K0"

pub const reserve_lovelace = 20_000_000

pub const premium_lovelace = 5_000_000

pub const service_fee_lovelace = 2_000_000

pub type Deployment {
  version: Int,
  settlement_genesis: ByteArray,
  settings_policy: ByteArray,
  covered_reset: ByteArray,
  system_start_ms: Int,
  checkpoint_slot: Int,
  checkpoint_hash: ByteArray,
  fee_address: Address,
}

pub type RiskSettings {
  config: RiskConfig,
}

pub type RiskConfig {
  paused: Bool,
  deployment_id: ByteArray,
  attestor_key: ByteArray,
}

pub type Terms {
  policy_id: ByteArray,
  deployment_id: ByteArray,
  provider: Address,
  buyer: Address,
  beneficiary: Address,
  pool: ByteArray,
  epoch: Int,
  quote_until_ms: Int,
  attestor_key: ByteArray,
}

pub type PolicyDatum {
  Offer(Terms)
  Active(Terms)
}

pub type Event {
  version: Int,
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

pub type MintAction {
  Issue
  Burn
}

pub type SpendAction {
  Accept
  Cancel
  Claim { event: Event, signature: ByteArray }
  Expire
}

pub type PaymentKind {
  ProviderPremium
  ServiceFee
  Payout
  ReserveReturn
}

pub type Receipt {
  version: Int,
  policy_id: ByteArray,
  kind: PaymentKind,
  top_up: Int,
}

pub fn receipt_lovelace(kind: PaymentKind, top_up: Int) -> Int {
  let principal = when kind is {
    ProviderPremium -> premium_lovelace - service_fee_lovelace
    ServiceFee -> service_fee_lovelace
    Payout | ReserveReturn -> reserve_lovelace
  }
  expect top_up >= 0 && top_up <= max_int - principal
  principal + top_up
}
