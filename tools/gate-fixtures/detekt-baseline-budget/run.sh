#!/usr/bin/env bash
set -euo pipefail

checker="$REPO_ROOT/tools/check-detekt-baseline-budget.ts"
fixture="$FIXTURE_DIR"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

run_checker() {
  bun "$checker" --baseline "$1" --budget "$2"
}

if [ "$CASE_KIND" = "compliant" ]; then
  bun test "$GATE_FIXTURE_DIR/xml.test.ts"
  run_checker "$fixture/detekt-baseline.xml" "$fixture/detekt-baseline-budget.json"
  exit 0
fi

# Preserve the ordinary budget regression represented by the checked-in violation pair.
if run_checker "$fixture/detekt-baseline.xml" "$fixture/detekt-baseline-budget.json" > "$tmp/budget.log" 2>&1; then
  echo "FAIL-OPEN: baseline growth passed its budget" >&2
  exit 0
fi
if ! grep -Fq "bun tools/check-detekt-baseline-budget.ts --print-current > detekt-baseline-budget.json" "$tmp/budget.log"; then
  echo "FAIL: detekt recovery diagnostic does not name the native CLI" >&2
  cat "$tmp/budget.log" >&2
  exit 0
fi

# ElementTree counts ID elements introduced by internal general-entity expansion.
cat > "$tmp/entity-baseline.xml" <<'XML'
<!DOCTYPE SmellBaseline [<!ENTITY issue "<ID>TooManyFunctions:Foo</ID>">]>
<SmellBaseline><CurrentIssues>&issue;</CurrentIssues></SmellBaseline>
XML
printf '%s\n' '{"schemaVersion":1,"total":0,"byRule":{}}' > "$tmp/zero-budget.json"
if run_checker "$tmp/entity-baseline.xml" "$tmp/zero-budget.json" > "$tmp/entity.log" 2>&1; then
  echo "FAIL-OPEN: an entity-expanded descendant ID was not counted" >&2
  exit 0
fi
if ! grep -Fq "TooManyFunctions: 1 > budget 0" "$tmp/entity.log"; then
  echo "FAIL: entity-expanded ID did not produce its expected per-rule budget failure" >&2
  cat "$tmp/entity.log" >&2
  exit 0
fi

# XML parsers must reject adjacent attributes without required whitespace.
cat > "$tmp/malformed-baseline.xml" <<'XML'
<SmellBaseline><ID a="x"b="y">RuleA:One</ID></SmellBaseline>
XML
printf '%s\n' '{"schemaVersion":1,"total":1,"byRule":{"RuleA":1}}' > "$tmp/matching-budget.json"
if run_checker "$tmp/malformed-baseline.xml" "$tmp/matching-budget.json" > "$tmp/malformed.log" 2>&1; then
  echo "FAIL-OPEN: malformed adjacent XML attributes passed" >&2
  exit 0
fi
if ! grep -Eqi "parser error|not well-formed" "$tmp/malformed.log"; then
  echo "FAIL: malformed XML failed for a reason other than XML parsing" >&2
  cat "$tmp/malformed.log" >&2
  exit 0
fi

# External entities must not read local files while preserving internal-entity expansion.
printf '%s\n' '<ID>ShouldNotLeak:Secret</ID>' > "$tmp/external.xml"
cat > "$tmp/external-entity-baseline.xml" <<XML
<!DOCTYPE SmellBaseline [<!ENTITY issue SYSTEM "$tmp/external.xml">]>
<SmellBaseline><CurrentIssues>&issue;</CurrentIssues></SmellBaseline>
XML
if run_checker "$tmp/external-entity-baseline.xml" "$tmp/zero-budget.json" > "$tmp/external.log" 2>&1; then
  echo "FAIL-OPEN: external entity was accepted" >&2
  exit 0
fi
if grep -Fq "ShouldNotLeak" "$tmp/external.log"; then
  echo "FAIL: external entity content reached diagnostics" >&2
  cat "$tmp/external.log" >&2
  exit 0
fi

# Match Python dict own-key/default-zero lookup for prototype-named rule IDs.
for rule in constructor __proto__; do
  printf '<SmellBaseline><ID>%s:Foo</ID></SmellBaseline>\n' "$rule" > "$tmp/prototype-baseline.xml"
  printf '%s\n' '{"schemaVersion":1,"total":1,"byRule":{}}' > "$tmp/prototype-absent.json"
  if run_checker "$tmp/prototype-baseline.xml" "$tmp/prototype-absent.json" > "$tmp/prototype-absent.log" 2>&1; then
    echo "FAIL-OPEN: missing $rule limit inherited a JavaScript property" >&2
    exit 0
  fi
  if ! grep -Fq "$rule: 1 > budget 0" "$tmp/prototype-absent.log"; then
    echo "FAIL: missing $rule limit did not default to zero" >&2
    cat "$tmp/prototype-absent.log" >&2
    exit 0
  fi

  printf '{"schemaVersion":1,"total":1,"byRule":{"%s":1}}\n' "$rule" > "$tmp/prototype-present.json"
  if ! run_checker "$tmp/prototype-baseline.xml" "$tmp/prototype-present.json" > "$tmp/prototype-present.log" 2>&1; then
    echo "FAIL: present own $rule limit was not honored" >&2
    cat "$tmp/prototype-present.log" >&2
    exit 0
  fi

  printf '{"schemaVersion":1,"total":1,"byRule":{"%s":0}}\n' "$rule" > "$tmp/prototype-zero.json"
  if run_checker "$tmp/prototype-baseline.xml" "$tmp/prototype-zero.json" > "$tmp/prototype-zero.log" 2>&1; then
    echo "FAIL-OPEN: present own $rule zero limit was ignored" >&2
    exit 0
  fi
  if ! grep -Fq "$rule: 1 > budget 0" "$tmp/prototype-zero.log"; then
    echo "FAIL: present own $rule zero limit was not used" >&2
    cat "$tmp/prototype-zero.log" >&2
    exit 0
  fi
done

exit 1
