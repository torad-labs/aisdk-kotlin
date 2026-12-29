# CLAUDE.md: `ai.torad:torad-aisdk`

This is a **published, ABI-validated Kotlin Multiplatform library**: it runs `explicitApi()` and commits Kotlin ABI dumps (`api/*.api`, `api/*.klib.api`). The public API is a contract. Once `0.3.0-beta01` ships, breaking it costs consumers a recompile or a `NoSuchMethodError`, so optimize for evolvability, not for matching another SDK's surface. The rules below are enforced where noted and binding.

## Working agreement

- Every commit passes `bash .claude/hooks/rules/ci-gate.sh` (the pre-commit hook runs it). Never `--no-verify`, never a gate-skip env.
- A public API change regenerates the ABI dumps (`./gradlew updateKotlinAbi`) and updates `CHANGELOG.md` and `INTERFACE_CONTRACT.md` (the API-review gate expects both).
- Match the surrounding code's idioms; the architecture gate (ast-grep rules in `.rules/kotlin/ast-grep/`) encodes many of them.

## Public value types: no `data class` in the public API

Adding a field to a public `data class` breaks binary compatibility twice (the constructor and the synthesized `copy()`), and `@JvmOverloads`, defaults and `@ConsistentCopyVisibility` do not fix it. Default to `@Poko class` (drewhamilton/poko, generates `equals`/`hashCode`/`toString`, omits `copy()`/`componentN()`).

- **Produced, read-only types** (results, responses, metadata, usage, step results): `@Poko class` with a **public** positional constructor. Appending a field is an accepted, ABI-dump-recorded change that is safe for every read site, and the public constructor keeps fakes and fixtures testable (`AgentEvent`, `StreamEvent`, `MCPToolDefinition`, ...). Rationale: `docs/reports/pre-beta-abi-audit.md` F1.
- **Types consumers build** (settings, params, options, config): `@Poko class` with an `internal constructor`, a builder with private vars and public setter methods (no public `var`; the no-public-mutable-var gate fails it), and a DSL factory (`CohereProviderSettings { apiKey("...") }`). A public `data class` with a DSL bolted on does not fix the trap. Migrate existing positional call sites to the DSL.
- **Builder-built types holding a function or other non-value field** (transform lambda, auth/id provider, transport): a plain regular class (not `@Poko`, not `data`) with an internal constructor, builder and DSL factory. Keep identity equality; never use `@Poko.Skip` to force value semantics onto a closure holder.
- **`data class`** only for genuinely frozen, small, wire-shaped types that will never grow (a 2-field id/ref). "Probably won't change" is not "won't change"; when unsure, `@Poko`.

The full pattern with code and the library-author references is in `docs/public-api-value-types.md`; read it when adding or reshaping a public type.

### Data-class budget gate

`ci-gate.sh` runs the public data-class budget gate (`.claude/hooks/rules/detect-public-data-class-budget.py` plus `data-class-budget.json`) in pre-commit and CI. It counts public `data class` declarations in `src/commonMain/kotlin` and fails when the count rises above the budget. The budget is a one-way ratchet: re-seed downward only (`--update`) after demoting a type to `@Poko`. Never raise it to land a new data class; demote one instead. The current floor is `[meas: public_data_class_floor]`. The grandfathered set is being migrated case by case (`docs/data-class-audit.md`, backlog BL-058/A1). Nested, internal and function-local data classes are not budgeted.

## Gate misfires: fix the gate, not the result

A misfire is a defect in the trust boundary, never permission to route around it, weaken the test or land a fake-green commit. Repair path:

1. Reproduce the false positive or inert rule in the smallest fixture.
2. Fix the rule, hook or detector that made the wrong claim.
3. Add or update the fixture proving both directions (bad example matches, good example does not).
4. Re-run `bash .claude/hooks/rules/ci-gate.sh` and the relevant hook suite.

Ast-grep fixtures live in `.claude/hooks/rules/manifest.json`, validated by `.claude/hooks/rules/validate_rules.py` in parse mode and `--manifest` semantic mode. A rule edit without a fixture is incomplete; an enabled rule that cannot match its bad example is dead code.

Budget gates are one-way ratchets. When a legitimate change grows a tracked file or exhausts a public-surface budget, re-seed in the same commit with the smallest reviewed increase; when reducing debt, re-seed downward. Never raise a budget to hide accidental drift.

## Measurements

Measured numbers live in `dev/measurements.toml` and change only through `dev/measurements_ledger.py`. Do not copy coverage, gate latency, rule counts or budget floors into prose; cite keys such as `[meas: coverage_branch_percent]`. To change a value, supersede the entry and add a measured one with date, HEAD, exact command and tool versions. Estimates stay out.

## Ast-grep rules

The Kotlin rule package (`.rules/kotlin/ast-grep/rules/*.yaml` law, `rules-style/*.yaml` opt-in) is for project-specific structural invariants, codemods and structural search, not generic linting (detekt/ktlint/Android-Lint concerns stay out).

- **One owner per invariant.** Before adding a rule, check `docs/ast-grep-rule-audit.md` (the dedupe table), detekt, Konsist (`src/jvmTest/kotlin/ai/torad/aisdk/arch/`), existing ast-grep rules and `.claude/hooks/rules/detect-*.py`. Two detectors re-checking the same shape at the same layer is drift risk. Mirroring a Konsist or detekt invariant at an earlier layer (single-file, structural, no edit-time layer yet; see `docs/enforcement-layers.md`) is expected.
- **Never attach `fix:` to a safety or architecture rule** (`no-globalscope`, `no-not-null-assertion`, import boundaries); those need a human redesign. `fix:` is for mechanical migrations only.

Discovery, `stopBy` and codemod procedure: `docs/ast-grep-rule-authoring.md`.

## API shape

This is a green-room Kotlin port, not a Vercel transliteration. No loose top-level functions for public entry points. Use discoverable APIs: `TextGenerator(model).generate(...)`, object-qualified members (`Embedding.embed`, `ImageGeneration.generateImage`), PascalCase factories (`Tool(...)`, `Output.obj(...)`) and `Agent` subclasses. Docs and examples must match the real API.

## Scope

Targets Kotlin/KMP consumers (JVM, Android, Native/iOS). It does not serve JavaScript `@ai-sdk/react` clients (use the Vercel AI SDK). The UI message-stream types exist for Kotlin hosts: Kotlin encode/decode round-trips only, and JS-client wire interop is out of scope.
