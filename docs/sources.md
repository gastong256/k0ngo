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

## Stage 01 native references

The controlled chain uses the Linux binaries packaged with cardano-node 11.0.1. Both binaries report build revision `97036a66bcf8c89f687ae57a048eecc0389977ef`. The component versions below refer to the libraries in that build. [Release and dependency matrix](https://github.com/IntersectMBO/cardano-node/releases/tag/11.0.1)

| Question | Pinned source |
| --- | --- |
| How does the independent oracle obtain its inputs? | [CLI 11.0.0.0 local-state acquisition](https://github.com/IntersectMBO/cardano-cli/blob/6817fd6aef9a9e28b5dce35c5fc558da14688eb2/cardano-cli/src/Cardano/CLI/EraBased/Query/Run.hs#L1374) and [Cardano API 11.0.0.0 next/current computation](https://github.com/IntersectMBO/cardano-api/blob/53a77342de3fef8c8ac8c252c5f88f6eda73b2b5/cardano-api/src/Cardano/Api/LedgerState.hs#L2036) |
| What does the node sign and compare? | [Consensus 3.0.1.0 input and leader value](https://github.com/IntersectMBO/ouroboros-consensus/blob/c87aa760001e60f0f0d3353f793eb089adb917e7/ouroboros-consensus-protocol/src/ouroboros-consensus-protocol/Ouroboros/Consensus/Protocol/Praos/VRF.hs#L56), [crypto-praos 2.2.2.0 draft-03 bindings](https://github.com/IntersectMBO/cardano-base/blob/58a3814c049324578a1cbc7f8ab9e0edae42249a/cardano-crypto-praos/src/Cardano/Crypto/VRF/Praos.hs#L165) and [protocol-tpraos 1.5.0.0 finite-precision predicate](https://github.com/IntersectMBO/cardano-ledger/blob/30a3e666b84f9d056f464b3a00c56ab0c5bccacd/libs/cardano-protocol-tpraos/src/Cardano/Protocol/TPraos/BHeader.hs#L368) |
| Which state determines the context? | [Set distribution query](https://github.com/IntersectMBO/ouroboros-consensus/blob/c87aa760001e60f0f0d3353f793eb089adb917e7/ouroboros-consensus-cardano/src/shelley/Ouroboros/Consensus/Shelley/Ledger/Query.hs#L520), [Conway window selection](https://github.com/IntersectMBO/ouroboros-consensus/blob/c87aa760001e60f0f0d3353f793eb089adb917e7/ouroboros-consensus-cardano/src/ouroboros-consensus-cardano/Ouroboros/Consensus/Cardano/Node.hs#L686), [window arithmetic](https://github.com/IntersectMBO/cardano-ledger/blob/b7c17cf31871062b7883c46e3f367cb5e1b5db6c/eras/shelley/impl/src/Cardano/Ledger/Shelley/StabilityWindow.hs#L14) and [Praos nonce update and epoch tick](https://github.com/IntersectMBO/ouroboros-consensus/blob/c87aa760001e60f0f0d3353f793eb089adb917e7/ouroboros-consensus-protocol/src/ouroboros-consensus-protocol/Ouroboros/Consensus/Protocol/Praos.hs#L427) |
| What runs outside the Haskell node? | [gouroboros v0.225.4 pure-Go VRF](https://github.com/blinklabs-io/gouroboros/blob/b2d64a7c4a5a892371878ee0bf08f2018b5f4fb8/vrf/vrf.go) and [E34 predicate](https://github.com/blinklabs-io/gouroboros/blob/b2d64a7c4a5a892371878ee0bf08f2018b5f4fb8/consensus/eligibility.go) |
| Which additional boundary values can be replayed? | [Consecutive uint256 vectors from a pinned Haskell ledger-core 1.21.0.0 oracle](https://github.com/AndrewWestberg/jormanager/blob/fb09aa59cbcbac215b89308a50691343bff8e56b/src/test/resources/leaderlog/node-vectors.tsv#L282). The live schedule comparison uses the libraries in node 11.0.1. |
| Which clock does preprod use? | [Official preprod configuration](https://book.world.dev.cardano.org/environments/preprod/config.json), [Shelley genesis](https://book.world.dev.cardano.org/environments/preprod/shelley-genesis.json), [epoch 4 first slot](https://preprod.koios.rest/api/v1/blocks?abs_slot=eq.86400&select=abs_slot,epoch_no,hash,block_time) and [epoch 330 clock cross-check](https://preprod.koios.rest/api/v1/blocks?abs_slot=eq.140999982&select=abs_slot,epoch_no,hash,block_time) |

### Prospective timing observations

The December 11 study checked the hosted preprod index against the canonical
Shelley checkpoint, slot clock and genesis parameters. The recorded block
heights and slots reproduce elapsed time across four 2,160-successor spans.
The prospective HTTP timestamps measure when this reader received an answer.
The native node’s validated database supplies the covered inclusion and descendant.
[Preprod genesis](https://book.world.dev.cardano.org/environments/preprod/shelley-genesis.json) · [Sampled preprod heights](https://preprod.koios.rest/api/v1/blocks?block_height=in.(5509601,5509607,5511761,5511767,5513921,5513927,5516081,5516087,5518241)&select=block_height,abs_slot,block_time,hash,parent_hash) · [Timing probe’s designated block](https://preprod.koios.rest/api/v1/blocks?block_height=eq.5518252&select=block_height,abs_slot,block_time,hash,parent_hash)

The original Yaci draw used a different block and checkpoint from the timing
probe. Its sixth public successor occurred 142 seconds after its entropy block.
The critical path uses the event’s published December 13 18:00 UTC deadline.
[Historical anchor and sixth successor](https://preprod.koios.rest/api/v1/blocks?block_height=in.(5517770,5517776)&select=block_height,abs_slot,block_time,hash) · [Official event rules, section 2](https://alwaystrue.io/terms-hackathon)
