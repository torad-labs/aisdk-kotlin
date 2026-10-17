source "$GATE_FIXTURE_DIR/../beta-readiness-lib.sh"

good_workflow() {
  mkdir -p "$tmp/.github/workflows"
  cat > "$tmp/.github/workflows/ci.yml" <<'YAML'
name: CI
on: push
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10 # v6.0.3
        with:
          persist-credentials: false
      - run: echo ok
YAML
}

if [ "$CASE_KIND" = "compliant" ]; then
  good_workflow
  brc workflows
  exit 0
fi

# --- violation scenarios (self-judging; see beta-readiness-lib.sh) ---

# 1. Zero-scan: an empty workflows dir must FAIL, not report four oks. This is the exact
#    hole the hand-listed [ci.yml, release.yml] era had, generalized.
mkdir -p "$tmp/.github/workflows"
if brc workflows; then
  echo "FAIL-OPEN: zero workflows scanned but the sub-check passed" >&2
  exit 0
fi

# 2. Planted violations: unpinned action, no timeout-minutes, credential-persisting
#    checkout, global npm install — one workflow tripping all four checks.
cat > "$tmp/.github/workflows/ci.yml" <<'YAML'
name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm install -g something
YAML
if brc workflows; then
  echo "FAIL-OPEN: planted workflow violations passed" >&2
  exit 0
fi

# 3. Newline normalization: a CRLF workflow missing only timeout-minutes must still fail.
cat > "$tmp/.github/workflows/ci.yml" <<'YAML'
name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10
        with:
          persist-credentials: false
YAML
awk '{ printf "%s\r\n", $0 }' "$tmp/.github/workflows/ci.yml" > "$tmp/ci-crlf.yml"
mv "$tmp/ci-crlf.yml" "$tmp/.github/workflows/ci.yml"
if brc workflows > "$tmp/crlf.log" 2>&1; then
  echo "FAIL-OPEN: CRLF workflow missing timeout-minutes passed" >&2
  exit 0
fi
if ! grep -Fq "workflow jobs missing timeout-minutes: .github/workflows/ci.yml:build" "$tmp/crlf.log"; then
  echo "FAIL: CRLF workflow failed for a reason other than missing timeout-minutes" >&2
  cat "$tmp/crlf.log" >&2
  exit 0
fi

exit 1
