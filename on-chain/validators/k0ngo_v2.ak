use aiken/collection/dict
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, resolve_input}
use k0ngo/settings
use k0ngo/state
use k0ngo/types.{
  Active, Burn, Issue, MintAction, Offer, Payout, PolicyDatum, ProviderPremium,
  ReserveReturn, ServiceFee, Terms, max_int,
}
use k0ngo/v2.{Accept, Cancel, Claim, Deployment, Expire, SpendAction}
use k0ngo/windows

fn permits_new_risk(d: Deployment, t: Terms, tx: Transaction) -> Bool {
  v2.new_risk(d, t, settings.current(d.settings_policy, tx), tx.validity_range)
}

validator policy(deployment: Deployment, seed: OutputReference) {
  mint(action: MintAction, id: PolicyId, tx: Transaction) {
    when action is {
      Issue -> {
        expect state.minted_one(tx, id, 1)
        expect Offer(t) = state.continuation(tx, id)
        and {
          t.policy_id == id,
          state.valid_seed(seed),
          resolve_input(tx.inputs, seed).address == t.provider,
          state.signed_by(tx, t.provider),
          permits_new_risk(deployment, t, tx),
        }
      }
      Burn -> {
        let own = state.only_input(tx.inputs, id)
        // Consuming the authentic state also executes its spending purpose.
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
          permits_new_risk(deployment, t, tx),
          state.signed_by(tx, t.buyer),
          state.continuation(tx, id) == Active(t),
          state.paid_version(tx, 2, id, ProviderPremium, t.provider),
          state.paid_version(tx, 2, id, ServiceFee, deployment.fee_address),
        }
      }
      Cancel -> {
        expect Offer(_) = current
        and {
          state.signed_by(tx, t.provider),
          windows.fits(
            tx.validity_range,
            deployment.settlement_origin_ms,
            max_int,
          ),
          state.retired(tx, id),
          state.paid_version(tx, 2, id, ReserveReturn, t.provider),
        }
      }
      Claim { event, signature } -> {
        expect Active(_) = current
        expect Some(w) = v2.schedule(deployment, t.epoch)
        and {
          windows.fits(tx.validity_range, w.claim_from, w.claim_until),
          v2.qualifies_zero(deployment, t, event, signature),
          state.retired(tx, id),
          state.paid_version(tx, 2, id, Payout, t.beneficiary),
        }
      }
      Expire -> {
        expect Active(_) = current
        expect Some(w) = v2.schedule(deployment, t.epoch)
        and {
          windows.fits(tx.validity_range, w.claim_until, max_int),
          state.retired(tx, id),
          state.paid_version(tx, 2, id, ReserveReturn, t.provider),
        }
      }
    }
  }

  else(_) {
    fail
  }
}
