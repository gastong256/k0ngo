use aiken/collection/dict
use aiken/primitive/bytearray
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, resolve_input}
use k0ngo/settings
use k0ngo/state
use k0ngo/types.{
  Accept, Active, Burn, Cancel, Claim, Deployment, Expire, Issue, MintAction,
  Offer, Payout, PolicyDatum, ProviderPremium, ReserveReturn, ServiceFee,
  SpendAction, max_int, shelley_ms,
}
use k0ngo/windows
use k0ngo/wire

fn valid_seed(seed: Data) -> Bool {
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

validator policy(deployment: Deployment, seed: OutputReference) {
  mint(action: MintAction, id: PolicyId, tx: Transaction) {
    when action is {
      Issue -> {
        expect state.minted_one(tx, id, 1)
        expect Offer(t) = state.continuation(tx, id)
        and {
          t.policy_id == id,
          valid_seed(seed),
          resolve_input(tx.inputs, seed).address == t.provider,
          state.signed_by(tx, t.provider),
          settings.permits_new_risk(deployment, t, tx),
        }
      }
      Burn -> {
        let own = state.only_input(tx.inputs, id)
        // This full script address also requires the spend handler to succeed.
        let datum = state.funded_datum(own.output, id)
        state.terms(datum).policy_id == id && state.retired(tx, id)
      }
    }
  }

  spend(
    datum: Option<PolicyDatum>,
    action: SpendAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(current) = datum
    let t = state.terms(current)
    let id = t.policy_id
    let own = state.only_input(tx.inputs, id)
    expect own.output_reference == own_ref
    expect state.funded_datum(own.output, id) == current

    when action is {
      Accept -> {
        expect Offer(_) = current
        and {
          dict.is_empty(assets.tokens(tx.mint, id)),
          settings.permits_new_risk(deployment, t, tx),
          state.signed_by(tx, t.buyer),
          state.continuation(tx, id) == Active(t),
          state.paid(tx, id, ProviderPremium, t.provider),
          state.paid(tx, id, ServiceFee, deployment.fee_address),
        }
      }
      Cancel -> {
        expect Offer(_) = current
        and {
          state.signed_by(tx, t.provider),
          windows.fits(tx.validity_range, shelley_ms, max_int),
          state.retired(tx, id),
          state.paid(tx, id, ReserveReturn, t.provider),
        }
      }
      Claim { event, signature } -> {
        expect Active(_) = current
        expect Some(w) = windows.schedule(deployment, t.epoch)
        and {
          windows.fits(tx.validity_range, w.claim_from, w.claim_until),
          wire.qualifies_zero(deployment, t, event, signature),
          state.retired(tx, id),
          state.paid(tx, id, Payout, t.beneficiary),
        }
      }
      Expire -> {
        expect Active(_) = current
        expect Some(w) = windows.schedule(deployment, t.epoch)
        and {
          windows.fits(tx.validity_range, w.claim_until, max_int),
          state.retired(tx, id),
          state.paid(tx, id, ReserveReturn, t.provider),
        }
      }
    }
  }

  else(_) {
    fail
  }
}
