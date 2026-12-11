use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{
  Address, Pointer, from_script, from_verification_key, with_delegation_key,
}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types as library
use k0ngo/settings
use k0ngo/types.{
  Deployment, RiskConfig, RiskSettings, Terms, max_int, shelley_ms,
}
use k0ngo/windows.{fits, new_risk, schedule}
use k0ngo/wire.{deployment_id, preprod_genesis}

const hash28 = #"cbce051dff0f42c045d7f8fc9d2c6b6bfd4c6e2b2a70294cb377c1be"

const hash32 =
  #"4e27f5fef39eb35ef50ed33e4204a1ccd59a6a70b30a044dff004af15add61d2"

const cutoff = 1_796_997_189_000

const claim_start = 1_796_997_381_000

fn deployment() -> Deployment {
  Deployment {
    version: 1,
    settlement_genesis: preprod_genesis,
    settings_policy: hash28,
    covered_reset: hash32,
    system_start_ms: 1_796_997_021_000,
    checkpoint_slot: 0,
    checkpoint_hash: hash32,
    fee_address: from_verification_key(hash28),
  }
}

fn quote(d: Deployment) -> Terms {
  let payee = from_verification_key(hash28)
  Terms {
    policy_id: hash28,
    deployment_id: deployment_id(d),
    provider: payee,
    buyer: payee,
    beneficiary: payee |> with_delegation_key(hash28),
    pool: hash28,
    epoch: 5,
    quote_until_ms: cutoff,
    attestor_key: hash32,
  }
}

fn current(d: Deployment) -> RiskConfig {
  RiskConfig {
    paused: False,
    deployment_id: deployment_id(d),
    attestor_key: hash32,
  }
}

fn finite(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: False },
  }
}

test gate_r_clock_and_conservative_rounding() {
  let d = deployment()
  expect Some(w) = schedule(d, 5)
  expect Some(fractional) = schedule(
    Deployment { ..d, system_start_ms: d.system_start_ms + 321 },
    5,
  )
  and {
    w.cutoff == cutoff,
    86400 + ( w.cutoff - shelley_ms ) / 1000 == 141_313_989,
    w.claim_from == claim_start,
    w.claim_until == claim_start + 172_800_000,
    fractional.opens == w.opens + 1000,
    fractional.cutoff == w.cutoff,
    fractional.claim_from == w.claim_from + 1000,
    schedule(d, 2) == None,
    schedule(d, 4_294_967_296) == None,
    schedule(Deployment { ..d, checkpoint_slot: 1680 }, 5) == None,
    schedule(Deployment { ..d, system_start_ms: max_int }, 5) == None,
  }
}

test every_admitted_schedule_leaves_a_finite_expiry_range() {
  let last_second = max_int / 1000 * 1000
  let unusable_start = last_second - 360_000 - 172_800_000
  let d = deployment()
  let last_usable = Deployment { ..d, system_start_ms: unusable_start - 1000 }
  expect Some(w) = schedule(last_usable, 5)
  and {
    w.claim_until + 1000 == last_second,
    fits(finite(w.claim_until, last_second), w.claim_until, max_int),
    schedule(Deployment { ..d, system_start_ms: unusable_start }, 5) == None,
  }
}

test purchase_recomputes_quote_limit_even_when_tx_is_early() {
  let d = deployment()
  let t = quote(d)
  let live = current(d)
  let early = finite(cutoff - 3000, cutoff - 2000)
  let short_quote = Terms { ..t, quote_until_ms: cutoff - 2000 }
  let false_clock = Deployment {
    ..d,
    system_start_ms: d.system_start_ms + 60_000,
  }
  and {
    new_risk(d, t, live, finite(cutoff - 1000, cutoff)),
    new_risk(d, short_quote, live, early),
    !new_risk(d, t, live, finite(cutoff - 1000, cutoff + 1000)),
    !new_risk(d, short_quote, live, finite(cutoff - 3000, cutoff - 1000)),
    !new_risk(d, Terms { ..t, quote_until_ms: cutoff + 1000 }, live, early),
    !new_risk(d, Terms { ..t, quote_until_ms: cutoff - 1 }, live, early),
    !new_risk(false_clock, quote(false_clock), live, early),
    !new_risk(d, t, RiskConfig { ..live, paused: True }, early),
    !new_risk(d, t, RiskConfig { ..live, attestor_key: preprod_genesis }, early),
  }
}

test new_risk_requires_well_formed_identity_keys_and_full_payees() {
  let d = deployment()
  let t = quote(d)
  let live = current(d)
  let r = finite(cutoff - 1000, cutoff)
  let pointer = Address {
    ..t.buyer,
    stake_credential: Some(
      Pointer { slot_number: 1, transaction_index: 0, certificate_index: 0 },
    ),
  }
  and {
    !new_risk(
      d,
      Terms { ..t, attestor_key: #"" },
      RiskConfig { ..live, attestor_key: #"" },
      r,
    ),
    !new_risk(d, Terms { ..t, pool: #"" }, live, r),
    !new_risk(d, Terms { ..t, policy_id: hash32 }, live, r),
    !new_risk(d, Terms { ..t, buyer: pointer }, live, r),
    !new_risk(d, Terms { ..t, provider: from_script(hash28) }, live, r),
    !new_risk(
      d,
      Terms { ..t, beneficiary: from_verification_key(#"01") },
      live,
      r,
    ),
    !new_risk(
      d,
      Terms { ..t, beneficiary: t.buyer |> with_delegation_key(#"") },
      live,
      r,
    ),
    schedule(Deployment { ..d, settings_policy: #"" }, 5) == None,
    schedule(Deployment { ..d, covered_reset: hash28 }, 5) == None,
  }
}

test claim_and_expiry_admit_disjoint_whole_ranges() {
  expect Some(w) = schedule(deployment(), 5)
  let boundary = w.claim_until
  let last_claim = finite(boundary - 1000, boundary)
  let first_expiry = finite(boundary, boundary + 1000)
  let straddles = finite(boundary - 1000, boundary + 1000)
  and {
    fits(finite(w.claim_from, w.claim_from + 1000), w.claim_from, boundary),
    fits(last_claim, w.claim_from, boundary),
    !fits(last_claim, boundary, max_int),
    fits(first_expiry, boundary, max_int),
    !fits(first_expiry, w.claim_from, boundary),
    !fits(straddles, w.claim_from, boundary),
    !fits(straddles, boundary, max_int),
    !fits(
      finite(w.claim_from - 1000, w.claim_from + 1000),
      w.claim_from,
      boundary,
    ),
    !fits(finite(boundary, boundary), boundary, max_int),
    !fits(finite(boundary + 1000, boundary), boundary, max_int),
    !fits(finite(boundary + 1, boundary + 1000), boundary, max_int),
    !fits(interval.after(boundary), boundary, max_int),
    !fits(interval.before(boundary), w.claim_from, boundary),
    !fits(interval.between(w.claim_from, boundary), w.claim_from, boundary),
  }
}

fn settings_reference(d: Deployment, config: RiskConfig) -> Input {
  let current_data: Data = RiskSettings { config }
  Input {
    output_reference: OutputReference {
      transaction_id: hash32,
      output_index: 0,
    },
    output: Output {
      address: from_script(d.settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(d.settings_policy, settings.settings_token_name, 1),
      datum: InlineDatum(
        library.SettingsDatum {
          current: current_data,
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

fn admit(d: Deployment, refs: List<Input>) -> Bool {
  settings.permits_new_risk(
    d,
    quote(d),
    Transaction {
      ..placeholder,
      reference_inputs: refs,
      validity_range: finite(cutoff - 1000, cutoff),
    },
  )
}

test authentic_settings_gates_both_new_risk_paths() {
  let d = deployment()
  let c = current(d)
  and {
    admit(d, [settings_reference(d, c)]),
    !admit(d, [settings_reference(d, RiskConfig { ..c, paused: True })]),
    !admit(
      d,
      [settings_reference(d, RiskConfig { ..c, attestor_key: preprod_genesis })],
    ),
  }
}

test new_risk_requires_settings_reference() fail {
  admit(deployment(), [])
}

test new_risk_rejects_duplicate_settings_references() fail {
  let d = deployment()
  let ref = settings_reference(d, current(d))
  admit(d, [ref, ref])
}

test new_risk_rejects_lookalike_settings_token() fail {
  let d = deployment()
  let other = Deployment {
    ..d,
    settings_policy: #"abababababababababababababababababababababababababababab",
  }
  admit(d, [settings_reference(other, current(d))])
}

test new_risk_checks_complete_settings_address() fail {
  let d = deployment()
  let ref = settings_reference(d, current(d))
  let wrong_address = ref.output.address |> with_delegation_key(hash28)
  admit(
    d,
    [Input { ..ref, output: Output { ..ref.output, address: wrong_address } }],
  )
}

test new_risk_rejects_the_scaffolds_pause_only_payload() fail {
  let d = deployment()
  let ref = settings_reference(d, current(d))
  let old_current: Data = Some(False)
  let old = library.SettingsDatum {
    current: old_current,
    next: None,
    next_apply: None,
  }
  admit(
    d,
    [Input { ..ref, output: Output { ..ref.output, datum: InlineDatum(old) } }],
  )
}

test only_applied_settings_authorize_new_risk() {
  let d = deployment()
  let live = current(d)
  let ref = settings_reference(d, live)
  let proposed: Data = RiskSettings {
    config: RiskConfig { ..live, paused: True },
  }
  let applied: Data = RiskSettings { config: live }
  let pending = library.SettingsDatum {
    current: applied,
    next: Some(proposed),
    next_apply: Some(cutoff),
  }
  let still_paused = library.SettingsDatum {
    ..pending,
    current: proposed,
    next: Some(applied),
  }
  and {
    admit(
      d,
      [
        Input {
          ..ref,
          output: Output { ..ref.output, datum: InlineDatum(pending) },
        },
      ],
    ),
    !admit(
      d,
      [
        Input {
          ..ref,
          output: Output { ..ref.output, datum: InlineDatum(still_paused) },
        },
      ],
    ),
  }
}
