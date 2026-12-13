# K0NGO pilot

K0NGO covers **zero eligible leadership slots** for a named registered stake
pool over one complete epoch. Missing a block or receiving no rewards cannot
establish this event. Settlement targets Cardano preprod. The covered chain is
the explicitly identified native controlled Conway chain. Gate R verified
historical schedules on that chain. Version 2 freezes the two settlement
profiles for new policies.
The project blueprint enforces all five financial transitions for the issued
v1 program and both v2 profiles. The isolated v2 profile has confirmed prospective purchases,
a full payout for zero eligible slots and a positive policy’s reserve return on Yaci.
The public preprod profile has two confirmed, fully funded purchases for
covered epoch 48. Public claim and expiry remain pending. [Preprod release and transactions](../README.md#epoch-48-policies). [Confirmed Yaci transactions](../evidence/fixture/financial-v2/measurements.json) · [Gate R](../docs/praos-feasibility.md) · [Executable interfaces](interfaces.md)

## What the parties agree to

One provider posts 20 ADA and names a pool, epoch, buyer, beneficiary and
quote deadline. The buyer can accept while both the quote and the authenticated
purchase window are open. At acceptance, 3 ADA goes to the provider and
2 ADA to the service. The premium is irrevocable. The beneficiary's fixed
obligation is 20 ADA. These amounts are transparent pilot terms paid in
integer lovelace. They carry no calibrated fair-price or demand claim.

The provider can withdraw an unaccepted offer with its signature. Acceptance
locks the reserve through the claim interval. Anyone can present a qualifying
event certificate and pay the fixed beneficiary during the deployment’s claim
interval following the covered epoch. Once the interval ends, anyone can
return the unused reserve to the provider. The state token is burned in
either case. The settlement transaction funds its own fees and any necessary
payment top-up. Administrative pause gates issuance and acceptance.

The provider may name any buyer who controls a supported payment key.
Pool ownership and insurable interest are outside the spending rules.
Third-party buyers need the pool operator's cooperation. Only a holder
authorized to use the effective VRF secret can generate the local proofs.
A named buyer unable to obtain them bears that availability risk. The attestor
independently obtains chain context and certifies the same reusable fact
for all compatible policies. A copied certificate never confers a right to
redirect another policy's reserve.

## Prospective deployment profiles

Both v2 profiles cover the same native Conway chain and use a designated
future canonical preprod block for external entropy. The settlement ledger
authenticates the purchase, carries the reserve and confirms its release.

| Deployment | Settlement ledger | Required successors of the preprod entropy block | Claim window from covered epoch end |
| --- | --- | ---: | ---: |
| Isolated integration | The identified Yaci genesis and reset | 6 | 15 minutes |
| Public pilot | Canonical preprod | 2,160 | 24 hours |

The deployment digest binds the profile, chain pins, template, Settings and
dedicated 1/1 authority. The profile determines the cutoff and entropy rules.
Existing v1 policies keep their original 48-hour claim window. V2 admission
rejects the archived release that selected Yaci with preprod genesis.
A v2 deployment requires the matching financial template, live identity and
history checks, and confirmations on its named settlement ledger.
[V2 interface and signed bytes](interfaces.md#v2-deployment-profiles) · [Measured timing and assumptions](../docs/praos-feasibility.md#settlement-profiles-and-time-budget)

## Risk retained by the pilot

Positive future effective stake and registration are conditions for a usable
event. The provider accepts stake changes, potential selection by informed
buyers, and concentration across separately funded policies. The prospective
rule depends on fresh preprod entropy outside the controlled operator's
knowledge at acceptance. The operator retains withholding and fork-selection
power. One attestor can withhold or sign falsely. Full reserves secure the
stated obligation under the contract conditions. Premium affordability,
willingness to pay, aggregate exposure and profitability remain business
questions. The pilot uses test ADA and one provider per policy. [Financial and trust rules](interfaces.md) · [Threat model](../docs/security.md)
