# Underwriting and service economics

A stake pool operator pays the premium to transfer the risk of zero eligible
leadership slots in one complete epoch. The capital provider funds the fixed
reserve before offering coverage and receives its part of the irrevocable
premium on acceptance. The service address receives a disclosed fixed fee.
The authorized attestor verifies the event before signing. The pilot fixes
the payout at 20 ADA and splits a 5 ADA premium into 3 ADA for the provider
and 2 ADA for the service. Manual quotes can use this split with explicit
cost assumptions. [Pilot terms](../spec/k0ngo.md)

## Reproduce the arithmetic

```sh
just economics --sensitivity
just economics --stake 0.0001 --lock-hours 336
just test-economics
```

The default illustration assumes 432,000 opportunities, an active slot
coefficient of 0.05 and a fixed prospective effective stake share of
0.00005. These are hypothetical inputs. The model assumes independent slot
outcomes with probability `p = 1 - (1 - f)^stake` for each opportunity,
so `q = (1 - p)^N` and the expected gross payout is `C × q`. The command
uses `log1p` and `expm1` for small probabilities and computes `q` directly
in log space. Values near zero can underflow in the probability display.
The command reports each monetary result to the nearest whole lovelace,
ties to even, after calculating with the unrounded estimates.
Native evidence and consensus use the pinned verifier.
[Native eligibility rules](praos-feasibility.md)

The provider receives premium minus service fee. From that receipt the model
deducts expected payout, 0.4 ADA in illustrative provider transaction costs,
and simple capital cost on the full reserve at 8% annualized. The assumed
168-hour lock starts when the reserve is funded and extends through
settlement or expiry, including pre-purchase time, coverage, finality and
the claim window. Replace it with an estimate for the whole lock. The
service separately earns 2 ADA gross and incurs assumed transaction and
verification costs of 0.1 and 0.3 ADA per accepted policy. The buyer pays
an assumed additional 0.3 ADA network fee. Costs represent expected totals
by payer for one accepted policy. Idle offers, refund/cancellation fees,
operating overhead, failed submissions, risk loads and acquisition costs
need separate estimates. The model assumes every eligible claim pays and
does not credit unpaid or missed claims as income.

All rows vary the indicated inputs at the same 5 ADA buyer premium. The
40 ADA row tests economic sensitivity outside the fixed pilot terms.

| Illustration | Zero probability | Expected payout (ADA) | Provider expected result before risk load (ADA) | Service fee revenue / contribution (ADA) |
| --- | ---: | ---: | ---: | ---: |
| Baseline | 33.02% | 6.60 | −4.04 | 2.00 / 1.60 |
| One fifth of baseline stake | 80.12% | 16.02 | −13.46 | 2.00 / 1.60 |
| Double baseline stake | 10.91% | 2.18 | +0.39 | 2.00 / 1.60 |
| Double payout | 33.02% | 13.21 | −10.67 | 2.00 / 1.60 |
| Reduce service fee to 1 ADA | 33.02% | 6.60 | −3.04 | 1.00 / 0.60 |
| Double transaction and verification costs | 33.02% | 6.60 | −4.44 | 2.00 / 1.20 |
| Double reserve lock | 33.02% | 6.60 | −4.07 | 2.00 / 1.60 |

The baseline provider breaks even before risk load at about 12.85% zero
probability under these assumptions. The same quote is already underwater
on expected payouts alone at 33.02%. High-frequency zero events can require
a premium near the payout, so small pools may get more value from holding
reserves. The service contribution excludes fixed overhead. Neither payout
probabilities, costs, willingness to pay nor return on capital have been
measured for a customer cohort.

## Exposure and alternatives

- Two policies covering the same pool and epoch pay together when K=0.
  They require 40 ADA of total reserves in this example. Identical events
  double expected payout and quadruple payout variance relative to one
  policy. Independent events would double variance. Common randomness,
  stake shifts, strategic timing and shared operators can also correlate
  distinct policies.
- One trusted attestor serves the pilot. An unavailable attestor can delay
  a valid claim beyond expiry. A compromised signer can authorize false
  results across several policies. These shared risks remain even with
  the full reserve for each policy. [Trust model](security.md)
- Buyers can self-insure by accumulating treasury reserves, diversify
  revenue or seek more stable delegation. Self-insurance keeps control of
  funds and avoids premiums, but leaves losses with the operator.
- Eligibility is a narrow proxy for financial harm. An operator can incur
  a loss despite eligibility, for example through downtime. A zero epoch
  can also trigger a fixed payout above the actual cash shortfall. These
  mismatches create basis risk.
- Quote using a documented range of effective stake plausible at purchase,
  along with the verified deadline and liquidity assumptions. Stake or
  nonce data revealed after purchase can inform backtesting and evidence
  checks. Using it to price a past purchase would introduce look-ahead bias.

## Customer discovery

1. Which recurring expenses become difficult to cover during an epoch
   with no eligible slots, and how often does that happen?
2. How much ADA do you set aside today, and how long can those reserves
   absorb a shortfall before another source of funding is needed?
3. At what price would you choose a fixed payout over adding to reserves?
   How would the answer change for a more frequent event or a longer wait?
4. How much work would local proof generation add? What information would
   you be comfortable sharing and what trust would you require of the attestor?
5. As a provider, what lock duration, maximum correlated exposure, costs
   and return would make a fully reserved offer worthwhile?
