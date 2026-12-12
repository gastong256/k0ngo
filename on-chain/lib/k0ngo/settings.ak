//// Interface for both Issue and Accept. All spend-only exits use their own
//// immutable Terms. The Settings program is supplied by ContractsLibrary.

use aiken/collection/list
use cardano/address
use cardano/assets
use cardano/transaction.{InlineDatum, Transaction}
use contracts_library/settings/types as library
use k0ngo/types.{Deployment, RiskConfig, RiskSettings, Terms}
use k0ngo/windows

pub const settings_token_name = "settings"

pub fn current(policy: ByteArray, tx: Transaction) -> RiskConfig {
  // The library's get_settings_datum selects the first strict NFT. Here the
  // protocol also needs the selected input's full address and uniqueness.
  expect [reference] = list.filter(
    tx.reference_inputs,
    fn(input) {
      assets.has_nft_strict(input.output.value, policy, settings_token_name)
    },
  )
  expect reference.output.address == address.from_script(policy)
  expect assets.lovelace_of(reference.output.value) > 0
  expect reference.output.reference_script == None
  expect InlineDatum(data) = reference.output.datum
  expect settings: library.SettingsDatum = data
  expect active: RiskSettings = settings.current
  active.config
}

// This v1 reader is part of the issued template. Preserve its compiled hash.
pub fn permits_new_risk(d: Deployment, t: Terms, tx: Transaction) -> Bool {
  // The library's get_settings_datum selects the first strict NFT. Here the
  // protocol also needs the selected input's full address and uniqueness.
  expect [reference] = list.filter(
    tx.reference_inputs,
    fn(input) {
      assets.has_nft_strict(
        input.output.value,
        d.settings_policy,
        settings_token_name,
      )
    },
  )
  expect reference.output.address == address.from_script(d.settings_policy)
  expect assets.lovelace_of(reference.output.value) > 0
  expect reference.output.reference_script == None
  expect InlineDatum(data) = reference.output.datum
  expect settings: library.SettingsDatum = data
  expect active: RiskSettings = settings.current
  windows.new_risk(d, t, active.config, tx.validity_range)
}
