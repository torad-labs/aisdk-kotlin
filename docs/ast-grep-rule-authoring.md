# Ast-grep rule authoring

Task reference for `CLAUDE.md` ("Ast-grep rules"). Read it when writing, changing or debugging a rule in `.rules/kotlin/ast-grep/`. Fixtures live in `.claude/hooks/rules/manifest.json`.

## Discover and debug with ast-grep itself

Kotlin is a built-in ast-grep language (`language: kotlin`, extensions `kt`/`kts`): no grammar compilation, no `expandoChar`, no `customLanguages`.

1. Before writing any `kind:`-based rule, dump the concrete syntax tree of a representative snippet to confirm the real node kind: `ast-grep run --pattern '<snippet>' --lang kotlin --debug-query=cst`, or the ast-grep MCP tool `dump_syntax_tree`. ast-grep does not error on a kind that never occurs, so a guessed kind silently produces a rule that never matches.
2. Prove the rule matches its bad example and skips its good example (`test_match_code_rule` or `ast-grep scan --inline-rules`) before writing the manifest entry.
3. Check for false positives against the real tree with `mcp__ast-grep__find_code_by_rule` or `ast-grep scan` before proposing `error` severity.

## Relational fields need a deliberate `stopBy`

For `inside:`/`has:`/`precedes:`/`follows:`, `stopBy: end` searches every ancestor or descendant; omitting it checks only the immediate parent or child. Most checks here mean "this ancestor exists anywhere above" (visibility modifiers, enclosing package, enclosing function) and need `stopBy: end`. A few rules (`no-var-in-object-declaration`, `no-mutable-var-in-enum`, `no-top-level-mutable-var`) correctly omit it, because their invariant is about direct nesting and `stopBy: end` would over-match through intervening scopes. Decide from the CST whether the invariant is transitive or direct; do not default to `stopBy: end`.

## Dedupe law, in detail

Before adding a rule, consult and extend `docs/ast-grep-rule-audit.md`. Two detectors independently re-checking the identical shape at the identical layer can silently disagree; that is what the law forbids. Adding an edit-time, Claude-only ast-grep rule that mirrors an existing Konsist or detekt invariant is correct when the invariant is genuinely single-file and structural and has no edit-time layer yet (`docs/enforcement-layers.md`, four-layer model): the same invariant at an earlier layer closes a real gap.

## Codemod discipline

`fix:` is for mechanical migrations with one obviously-correct output (renames, import-path swaps, a fixed-default parameter insertion). Run a sanctioned codemod with `ast-grep scan --update-all --rule <rule.yaml> <dirs>`; use `--interactive` to review each hunk when the transform is not mechanical everywhere it matches.
