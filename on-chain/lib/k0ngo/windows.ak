//// POSIX milliseconds on the authenticated, one-second preprod segment.

use aiken/interval.{Finite, Interval, IntervalBound}
use k0ngo/types.{Deployment, RiskConfig, Terms, max_int}
use k0ngo/wire

pub type Windows {
  opens: Int,
  cutoff: Int,
  claim_from: Int,
  claim_until: Int,
}

fn ceil_second(ms: Int) -> Int {
  ( ms + 999 ) / 1000 * 1000
}

pub fn schedule(deployment: Deployment, epoch: Int) -> Option<Windows> {
  let start = deployment.system_start_ms
  let first = epoch * 600
  let opens = ceil_second(start + deployment.checkpoint_slot * 100)
  let cutoff = ( start + ( first - 1320 ) * 100 ) / 1000 * 1000
  let claim_from = ceil_second(start + ( first + 600 ) * 100)
  let claim_until = claim_from + 172_800_000
  if and {
    wire.valid_deployment(deployment),
    epoch >= 3,
    epoch <= 4_294_967_295,
    opens < cutoff,
    claim_until + 1000 <= max_int,
  } {
    Some(Windows { opens, cutoff, claim_from, claim_until })
  } else {
    None
  }
}

/// Both ledger bounds must be finite and grid aligned. The upper is exclusive.
pub fn fits(range: Interval, earliest: Int, latest: Int) -> Bool {
  when (range.lower_bound, range.upper_bound) is {
    (
      IntervalBound { bound_type: Finite(lo), is_inclusive: True },
      IntervalBound { bound_type: Finite(hi), is_inclusive: False },
    ) -> and {
        lo % 1000 == 0,
        hi % 1000 == 0,
        earliest <= lo,
        lo < hi,
        hi <= latest,
      }
    _ -> False
  }
}

/// Used for both issuance and acceptance with authenticated Settings.current.
pub fn new_risk(
  deployment: Deployment,
  terms: Terms,
  current: RiskConfig,
  range: Interval,
) -> Bool {
  when schedule(deployment, terms.epoch) is {
    None -> False
    Some(w) -> and {
        wire.valid_terms(terms),
        !current.paused,
        current.deployment_id == wire.deployment_id(deployment),
        terms.deployment_id == current.deployment_id,
        terms.attestor_key == current.attestor_key,
        terms.quote_until_ms % 1000 == 0,
        terms.quote_until_ms <= w.cutoff,
        fits(range, w.opens, terms.quote_until_ms),
      }
  }
}
