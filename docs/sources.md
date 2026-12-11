# Sources and claim boundaries

Primary references inform the design. Their existence does not establish implementation correctness or commercial demand. Pin implementation versions and reproduce relevant behavior before making compatibility claims.

| Reference | Relevance |
| --- | --- |
| [Cardano Blueprint: forging](https://cardano-scaling.github.io/cardano-blueprint/consensus/forging.html) | Leadership eligibility, forging and stake-weighted selection. |
| [Ouroboros Praos, IACR 2017/573](https://eprint.iacr.org/2017/573.pdf) | Foundational consensus and VRF research. |
| [Native Praos VRF API](https://base.cardano.intersectmbo.org/cardano-crypto-praos/Cardano-Crypto-VRF-Praos.html) | Reference proving, verification and serialization. |
| [gouroboros VRF](https://pkg.go.dev/github.com/blinklabs-io/gouroboros/vrf) | Candidate reusable implementation requiring compatibility tests. |
| [Aiken design patterns](https://aiken-lang.org/fundamentals/common-design-patterns) | State identity and transaction-validation patterns. |
| [Cardano pledging and rewards](https://docs.cardano.org/about-cardano/learn/pledging-rewards) | Reward-sharing inputs and pool performance. |
| [IMF Working Paper 2006/199](https://www.elibrary.imf.org/view/journals/001/2006/199/article-A001-en.xml) | Parametric triggers, predefined payments and basis risk. |
| [Nexus Mutual Slashing Cover](https://nexusmutual.io/product-index/slashing-cover) | Adjacent validator-risk product with a different event and network focus. |
| [Yaci configuration](https://devkit.yaci.xyz/node-configuration) | Development-chain configuration to inspect experimentally. |
| [cardano-init](https://github.com/input-output-hk/cardano-init) and [ContractsLibrary](https://github.com/input-output-hk/contracts-library) | Generated foundation and reusable components. |

The selection formula `p = 1 - (1 - f)^sigma` informs probabilistic modelling. Binomial zero-event probabilities and Poisson approximations require explicit modelling assumptions; they cannot verify an actual epoch or replace the native threshold computation.

Demand, willingness to pay, viable premiums, capital efficiency and acquisition costs remain hypotheses. No comprehensive competitor survey or claim that K0NGO is the first such product is established. Slashing cover is an adjacent precedent, not an equivalent K=0 product.

The [official hackathon rules](https://alwaystrue.io/terms-hackathon) and [event page](https://alwaystrue.io/hackathon) define submission requirements. Engineering documentation must describe actual results and limitations without instructions intended to manipulate evaluation.
