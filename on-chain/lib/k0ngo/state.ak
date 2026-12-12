//// Authentic state and attributable ADA payments for one applied policy.

use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Address, VerificationKey, from_script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use k0ngo/types.{
  Active, Offer, PaymentKind, PolicyDatum, Receipt, Terms, receipt_lovelace,
  reserve_lovelace, state_token_name,
}

pub fn terms(datum: PolicyDatum) -> Terms {
  when datum is {
    Offer(t) | Active(t) -> t
  }
}

pub fn valid_seed(seed: Data) -> Bool {
  if seed is OutputReference {
    and {
      bytearray.length(seed.transaction_id) == 32,
      seed.output_index >= 0,
      seed.output_index <= 65535,
    }
  } else {
    False
  }
}

pub fn signed_by(tx: Transaction, payee: Address) -> Bool {
  expect VerificationKey(key) = payee.payment_credential
  list.has(tx.extra_signatories, key)
}

pub fn carries_token(out: Output, id: PolicyId) -> Bool {
  assets.quantity_of(out.value, id, state_token_name) != 0
}

pub fn funded_datum(out: Output, id: PolicyId) -> PolicyDatum {
  expect out.address == from_script(id)
  expect out.reference_script == None
  let reserve = assets.from_lovelace(reserve_lovelace)
    |> assets.add(id, state_token_name, 1)
  expect out.value == reserve
  expect InlineDatum(raw) = out.datum
  expect datum: PolicyDatum = raw
  datum
}

pub fn only_input(inputs: List<Input>, id: PolicyId) -> Input {
  expect [own] = list.filter(inputs, fn(i) { carries_token(i.output, id) })
  own
}

pub fn continuation(tx: Transaction, id: PolicyId) -> PolicyDatum {
  expect [out] = list.filter(tx.outputs, fn(o) { carries_token(o, id) })
  funded_datum(out, id)
}

/// Inspect every name under this policy. Batches may mint under other IDs.
pub fn minted_one(tx: Transaction, id: PolicyId, quantity: Int) -> Bool {
  dict.to_pairs(assets.tokens(tx.mint, id)) == [
    Pair(state_token_name, quantity),
  ]
}

pub fn retired(tx: Transaction, id: PolicyId) -> Bool {
  minted_one(tx, id, -1) && !list.any(
    tx.outputs,
    fn(o) { carries_token(o, id) },
  )
}

// Match the tag before decoding the top-up or checking the destination. An
// ill-formed output with the same tag cannot be hidden beside a valid match.
fn has_tag(raw: Data, receipt_version: Int, id: Data, kind: Data) -> Bool {
  builtin.choose_data(
    raw,
    {
      let Pair(index, fields) = builtin.un_constr_data(raw)
      when fields is {
        [version, policy, purpose, ..] -> and {
            index == 0,
            version == builtin.i_data(receipt_version),
            policy == id,
            purpose == kind,
          }
        _ -> False
      }
    },
    False,
    False,
    False,
    False,
  )
}

pub fn paid(
  tx: Transaction,
  id: PolicyId,
  kind: PaymentKind,
  payee: Address,
) -> Bool {
  paid_version(tx, 1, id, kind, payee)
}

pub fn paid_version(
  tx: Transaction,
  version: Int,
  id: PolicyId,
  kind: PaymentKind,
  payee: Address,
) -> Bool {
  expect [out] = list.filter(
    tx.outputs,
    fn(o) {
      when o.datum is {
        InlineDatum(raw) -> has_tag(raw, version, id, kind)
        _ -> False
      }
    },
  )
  expect InlineDatum(raw) = out.datum
  expect receipt: Receipt = raw
  and {
    out.address == payee,
    out.reference_script == None,
    out.value == assets.from_lovelace(receipt_lovelace(kind, receipt.top_up)),
  }
}
