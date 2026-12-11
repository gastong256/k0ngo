# Tooling and source provenance

The project originates from `cardano-init` 0.6.1 with Aiken, MeshJS,
ContractsLibrary and Yaci DevKit. The initial repository is the generated gift
card/Settings example; K0NGO's intended protocol is specified separately.

The existing Aiken project pins compiler v1.1.24. The generated task files
require a compatible `just` version (at least 1.37), and the native Yaci npm
distribution is on the 0.12 line. Confirm actual manifests before changing any
version. Keep the on-chain and off-chain ContractsLibrary packages compatible.

Cardano engineering references are provided by
[cardano-dev-skills](https://github.com/cardano-foundation/cardano-dev-skills)
at revision
[`93a7eb7d4bac9b14119187605ea42586e6b389c3`](https://github.com/cardano-foundation/cardano-dev-skills/tree/93a7eb7d4bac9b14119187605ea42586e6b389c3).
That reference collection is Apache-2.0 licensed. Pinning it establishes which
source was consulted; it is not a security audit or proof of freshness of every
embedded example.

Resolve version-specific behavior using the actual project source and primary
tool documentation. In particular, this scaffold uses the npm Yaci runtime;
generic Docker-based instructions do not require changing that choice. The
project's strict test task owns the ephemeral devnet lifecycle.

The Settings validator is supplied through the corresponding library package
and is not the project's generated blueprint. Preserve that distinction when
constructing transactions. ContractsLibrary is pre-release; document substantive
behavior changes rather than updating packages as a routine cleanup.

## Primary references

- [cardano-init](https://github.com/input-output-hk/cardano-init)
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
- [Aiken installation](https://aiken-lang.org/installation-instructions)
- [Mesh documentation](https://meshjs.dev/)
- [Yaci npm distribution](https://devkit.yaci.xyz/getting-started/npm)
- [Codex project instructions](https://developers.openai.com/codex/guides/agents-md)
- [Codex skills](https://developers.openai.com/codex/skills)

Local agent configuration and credentials are not prerequisites for compiling
or running the public project. Reused code and substantive external components
must remain attributed in the relevant implementation and documentation.
