# Engineering workflow

K0NGO is developed against the canonical specification in `spec/`. Product
design, implemented behavior and verified results are separate records. This
document describes the development process; it does not claim that the
protocol or its checks have been completed.

## Change contract

For each change, identify the problem, intended outcome, prerequisites, owned
files, excluded scope, acceptance criteria and relevant validation commands.
Read the actual source before proposing a replacement architecture. Keep
interfaces explicit and reuse the scaffold's blueprint and connection seams.

Resolve contradictions in the specification before downstream implementations
depend on them. Important decisions record the alternatives, supporting
evidence and consequence. Routine implementation choices do not require a new
architecture document.

## Implementation and review

One integrator owns the combined branch, interfaces, dependency manifests,
lockfiles and deployment metadata. Independent exploration and review may run
concurrently. Concurrent writers use separate branches/worktrees with clear
file ownership. A worktree does not isolate network ports or local devnet state.

Review a known commit or a precisely identified working-tree change. Reviewers
report concrete failure modes, affected properties and reproduction steps.
Confirmed defects become regressions where a test meaningfully exercises the
behavior. Avoid tests that merely repeat implementation details or cosmetic
changes. A model-generated review is not an independent professional audit.

Use the smallest relevant checks during implementation and the complete
integration gate at milestones that change the financial circuit and before
release. If a validator changes, rebuild its blueprint and verify off-chain
bindings. Regenerate deployment identifiers after changes that alter scripts.

## Evidence and handoff

Record the revision, command, outcome and limitation of each check. Mark checks
not run as NOT_RUN, not PASS. Keep sensitive logs and operational prompts local;
publish reproducible technical evidence and material product limitations.

A stage closes when its acceptance criteria are demonstrated. A summary saying
"done" or a process exit code alone does not establish financial correctness.
The event-evidence feasibility experiment is a prerequisite for claiming an
authentic end-to-end K0NGO pilot.

## Repository discipline

Preserve unowned changes and the original scaffold history. Use narrow diffs
and stage intended files explicitly. Separate documentation, tooling and
functional changes when doing so makes review clearer. Never commit credentials
or machine-specific context. Public commands must work without private skills
or agent conversation history.

Normal project instructions describe engineering behavior. They do not direct
external evaluations, suppress defects or fabricate claims of successful checks.
