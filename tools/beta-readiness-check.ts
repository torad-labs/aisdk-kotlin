#!/usr/bin/env bun
/** Fast beta-readiness gate for local use and CI.
 *
 * This command checks release/quality wiring, not runtime behavior. It is cheap enough to run
 * after the heavier gates documented in docs/beta-readiness.md:
 *
 *   ./gradlew check publishToMavenLocal
 *   bash .claude/hooks/rules/ci-gate.sh
 *   bun tools/beta-readiness-check.ts
 */
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const GENERATED_TRACKED_COMPONENTS = new Set(["build", ".gradle", "out", "target", "node_modules", ".kotlin"]);
const README_MARKERS = [
  "<!-- beta-readiness:readme-sample:start -->",
  "<!-- beta-readiness:readme-sample:end -->",
] as const;
const CHECK_NAMES = [
  "detekt-budget",
  "readme-sample",
  "dependency-verification",
  "workflows",
  "generated-outputs",
  "release-changelog",
  "lenient-codec",
  "staging-fixture",
  "additional-gates",
] as const;
type CheckName = typeof CHECK_NAMES[number];
type Completed = { returncode: number; stdout: string; stderr: string };

class Reporter {
  errors: string[] = [];
  warnings: string[] = [];
  ok(message: string) { console.log(`ok - ${message}`); }
  warn(message: string) { this.warnings.push(message); console.log(`warn - ${message}`); }
  fail(message: string) { this.errors.push(message); console.log(`FAIL - ${message}`); }
}

async function run(command: string[]): Promise<Completed> {
  try {
    const child = Bun.spawn(command, { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    const [returncode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return {
      returncode,
      stdout: stdout.replace(/\r\n?/g, "\n"),
      stderr: stderr.replace(/\r\n?/g, "\n"),
    };
  } catch (error) {
    return {
      returncode: 127,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

async function checkDetektBudget(reporter: Reporter): Promise<void> {
  const result = await run(["bun", resolve(ROOT, "tools/check-detekt-baseline-budget.ts")]);
  if (result.returncode === 0) reporter.ok(result.stdout.trim() || "detekt baseline budget");
  else reporter.fail(`detekt baseline budget failed: ${(result.stderr || result.stdout).trim()}`);
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = resolve(dir, name);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) out.push(...filesUnder(path));
    else if (info.isFile()) out.push(path);
  }
  return out;
}

function checkReadmeSamplePresence(reporter: Reporter, strictReadme: boolean): void {
  const readmePath = resolve(ROOT, "README.md");
  const text = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  const hasMarkers = README_MARKERS.every(marker => text.includes(marker));
  const sampleTests = [
    ...filesUnder(resolve(ROOT, "smoke-tests")).filter(path => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      return name.includes("Readme") && name.includes("Sample");
    }),
    ...filesUnder(resolve(ROOT, "src")).filter(path => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      return name.includes("Readme") && name.includes("Sample") && name.endsWith("Test.kt");
    }),
  ];
  if (sampleTests.length) reporter.ok("README sample compile/smoke fixture present");
  else reporter.fail("missing README sample compile/smoke fixture (*Readme*Sample* under smoke-tests or src)");
  if (hasMarkers) reporter.ok("README sample extraction markers present");
  else if (strictReadme) reporter.fail("README sample extraction markers missing");
  else reporter.warn("README sample extraction markers missing; docs owner must add before strict beta gate");
}

function checkDependencyVerification(reporter: Reporter): void {
  const metadata = resolve(ROOT, "gradle/verification-metadata.xml");
  if (!existsSync(metadata)) {
    reporter.fail("gradle/verification-metadata.xml is missing");
    return;
  }
  const text = readFileSync(metadata, "utf8").replace(/\r\n?/g, "\n");
  if (!text.includes("<verification-metadata")) {
    reporter.fail("gradle/verification-metadata.xml does not look like Gradle verification metadata");
    return;
  }
  if (!text.includes("<sha256") && !text.includes("<sha512")) {
    reporter.fail("dependency verification metadata has no sha256/sha512 checksums");
    return;
  }
  reporter.ok("Gradle dependency verification metadata exists with checksums");
}

function workflowJobs(text: string): Map<string, string> {
  const jobsMatch = /^jobs:\n(?<body>.*?)(?=^[^\s#][^\n]*:|(?![\s\S]))/ms.exec(text);
  if (!jobsMatch?.groups?.body) return new Map();
  const body = jobsMatch.groups.body;
  const matches = [...body.matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)];
  const jobs = new Map<string, string>();
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index];
    const start = match.index! + match[0].length;
    const end = matches[index + 1]?.index ?? body.length;
    jobs.set(match[1], body.slice(start, end));
  }
  return jobs;
}

function checkoutSteps(text: string): Array<[number, string]> {
  const lines = text.split(/\r?\n/);
  const steps: Array<[number, string]> = [];
  for (let index = 0; index < lines.length; index++) {
    if (!/uses:\s*actions\/checkout@/.test(lines[index])) continue;
    const indent = lines[index].length - lines[index].trimStart().length;
    const block: string[] = [];
    for (const following of lines.slice(index + 1)) {
      if (!following.trim()) {
        block.push(following);
        continue;
      }
      const followingIndent = following.length - following.trimStart().length;
      if (followingIndent <= indent && following.trimStart().startsWith("-")) break;
      if (followingIndent <= indent - 2) break;
      block.push(following);
    }
    steps.push([index + 1, block.join("\n")]);
  }
  return steps;
}

function githubWorkflowPaths(): string[] {
  const dir = resolve(ROOT, ".github/workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map(name => resolve(dir, name))
    .sort();
}

function checkWorkflows(reporter: Reporter): void {
  const workflows = githubWorkflowPaths();
  if (!workflows.length) {
    reporter.fail("workflow checks scanned zero files (.github/workflows empty or missing)");
    return;
  }
  const unpinned: string[] = [];
  const missingTimeouts: string[] = [];
  const globalNpmInstalls: string[] = [];
  const credentialPersistingCheckouts: string[] = [];
  for (const workflow of workflows) {
    if (!existsSync(workflow)) {
      reporter.fail(`workflow missing: ${relative(ROOT, workflow)}`);
      continue;
    }
    const text = readFileSync(workflow, "utf8").replace(/\r\n?/g, "\n");
    const workflowName = relative(ROOT, workflow);
    for (const [jobName, jobBody] of workflowJobs(text)) {
      if (!/^    timeout-minutes:\s*\d+\s*$/m.test(jobBody)) {
        missingTimeouts.push(`${workflowName}:${jobName}`);
      }
    }
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const stripped = line.trim();
      const usesMatch = /^-?\s*uses:\s*([^#\s]+)/.exec(stripped);
      if (usesMatch) {
        const ref = usesMatch[1].includes("@") ? usesMatch[1].slice(usesMatch[1].indexOf("@") + 1) : "";
        if (!/^[0-9a-fA-F]{40}$/.test(ref)) {
          unpinned.push(`${workflowName}:${index + 1}: ${stripped}`);
        }
      }
      if (stripped.includes("npm install -g")) {
        globalNpmInstalls.push(`${workflowName}:${index + 1}: ${stripped}`);
      }
    }
    for (const [lineNumber, block] of checkoutSteps(text)) {
      if (!/^\s*persist-credentials:\s*false\s*$/m.test(block)) {
        credentialPersistingCheckouts.push(`${workflowName}:${lineNumber}`);
      }
    }
  }

  if (missingTimeouts.length) reporter.fail("workflow jobs missing timeout-minutes: " + missingTimeouts.join(", "));
  else reporter.ok("all workflow jobs have timeout-minutes");
  if (unpinned.length) reporter.fail("GitHub Actions are not SHA-pinned:\n  " + unpinned.join("\n  "));
  else reporter.ok("GitHub Actions are SHA-pinned");
  if (globalNpmInstalls.length) reporter.fail("global npm installs are present in workflows:\n  " + globalNpmInstalls.join("\n  "));
  else reporter.ok("workflows avoid global npm installs");
  if (credentialPersistingCheckouts.length) {
    reporter.fail(
      "actions/checkout without `persist-credentials: false` (the job token stays in " +
      ".git/config for every later step to read):\n  " + credentialPersistingCheckouts.join("\n  "),
    );
  } else reporter.ok("checkouts do not persist the job token");
}

async function checkNoGeneratedOutputsTracked(reporter: Reporter): Promise<void> {
  const result = await run(["git", "ls-files"]);
  if (result.returncode !== 0) {
    reporter.fail(`unable to inspect tracked files: ${result.stderr.trim()}`);
    return;
  }
  const offenders = result.stdout.split(/\r?\n/).filter(fileName =>
    fileName.split("/").some(part => GENERATED_TRACKED_COMPONENTS.has(part)),
  );
  if (offenders.length) reporter.fail("generated build outputs are tracked:\n  " + offenders.slice(0, 50).join("\n  "));
  else reporter.ok("no generated build output directories are tracked");
}

function projectVersion(): string | null {
  const props = readFileSync(resolve(ROOT, "gradle.properties"), "utf8");
  for (const line of props.split(/\r?\n/)) {
    if (line.startsWith("VERSION_NAME=")) return line.slice("VERSION_NAME=".length).trim();
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkReleaseVersionAndChangelog(reporter: Reporter): void {
  const version = projectVersion();
  if (!version) {
    reporter.fail("VERSION_NAME missing from gradle.properties");
    return;
  }
  const changelogPath = resolve(ROOT, "CHANGELOG.md");
  if (!existsSync(changelogPath)) reporter.fail("CHANGELOG.md is missing");
  else {
    const changelog = readFileSync(changelogPath, "utf8");
    if (new RegExp(`^##\\s+\\[?${escapeRegExp(version)}\\]?\\s*$`, "m").test(changelog)) {
      reporter.ok(`CHANGELOG.md has an entry for VERSION_NAME=${version}`);
    } else reporter.fail(`CHANGELOG.md is missing a '## ${version}' entry`);
  }

  const refName = process.env.GITHUB_REF_NAME ?? "";
  const prerelease = /-(alpha|beta|rc)([.-]?\d+)?$/.test(version);
  if (refName === "beta" || refName === "prod") {
    if (version.endsWith("-SNAPSHOT")) reporter.fail(`a release must not publish SNAPSHOT version ${version}`);
    else if (refName === "beta" && !prerelease) reporter.fail(`branch 'beta' expects a prerelease VERSION_NAME, got ${version}`);
    else if (refName === "prod" && prerelease) reporter.fail(`branch 'prod' expects a final VERSION_NAME, got prerelease ${version}`);
    else reporter.ok(`VERSION_NAME ${version} matches the '${refName}' release line`);
  } else {
    reporter.ok(`release-line/version check not applicable off beta|prod (ref: ${refName || "local"})`);
  }
}

function checkLocalStagingSmokeFixture(reporter: Reporter): void {
  const required = [
    "tools/run-local-staging-smoke",
    "smoke-tests/local-staging/settings.gradle.kts",
    "smoke-tests/local-staging/jvm-consumer/build.gradle.kts",
    "smoke-tests/local-staging/kmp-consumer/build.gradle.kts",
    "smoke-tests/local-staging/android-consumer/build.gradle.kts",
    "smoke-tests/ios-swift/AiSdkSmoke.swift",
    "tools/run-ios-swift-smoke",
  ];
  const missing = required.filter(path => !existsSync(resolve(ROOT, path)));
  if (missing.length) reporter.fail("local-staging smoke fixture is incomplete: " + missing.join(", "));
  else reporter.ok("local-staging consumer smoke fixture/scripts present");
}

function checkLenientCodecNotUsedForEncoding(reporter: Reporter): void {
  const offenders: string[] = [];
  let scanned = 0;
  for (const base of ["src/commonMain/kotlin", "src/commonTest/kotlin"]) {
    for (const path of filesUnder(resolve(ROOT, base)).filter(path => path.endsWith(".kt"))) {
      scanned++;
      const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
      for (const [lineNo, line] of text.split("\n").entries()) {
        if (line.includes("aiSdkJson.encode")) offenders.push(`${relative(ROOT, path)}:${lineNo + 1}: ${line.trim()}`);
      }
    }
  }
  if (scanned === 0) {
    reporter.fail("lenient-codec check scanned zero Kotlin files (src/*Main missing?)");
    return;
  }
  if (offenders.length) {
    reporter.fail("decode-lenient aiSdkJson is used for outbound encoding; use aiSdkOutputJson instead:\n  " + offenders.slice(0, 50).join("\n  "));
  } else reporter.ok("decode-lenient aiSdkJson is not used for outbound encoding");
}

async function checkAdditionalGates(reporter: Reporter): Promise<void> {
  const gates: Array<[string, string[]]> = [
    ["public API @since budget", ["node", "tools/check-public-api-since-budget.mjs"]],
    ["architecture file-size budget", ["node", "tools/check-architecture-budget.mjs"]],
    ["provider golden coverage", ["node", "tools/check-provider-golden-coverage.mjs"]],
    ["provider capability matrix", ["node", "tools/check-provider-capabilities.mjs"]],
    ["parity ledger claims", ["node", "tools/check-parity-claims.mjs"]],
    ["API review/error taxonomy", ["node", "tools/check-api-review.mjs"]],
  ];
  for (const [label, command] of gates) {
    const result = await run(command);
    if (result.returncode === 0) reporter.ok(result.stdout.trim() || label);
    else reporter.fail(`${label} failed: ${(result.stderr || result.stdout).trim()}`);
  }
}

function usage(): string {
  return [
    "usage: beta-readiness-check [-h] [--strict-readme] [--only CHECK]",
    "",
    "Fast beta-readiness gate for local use and CI.",
    "",
    "This command intentionally checks release/quality wiring, not runtime behavior. It",
    "is cheap enough to run after the heavier gates documented in docs/beta-readiness.md:",
    "",
    "  ./gradlew check publishToMavenLocal",
    "  bash .claude/hooks/rules/ci-gate.sh",
    "  bun tools/beta-readiness-check.ts",
    "",
    "options:",
    "  -h, --help       show this help message and exit",
    "  --strict-readme  fail if README extraction markers are missing; default is warn because docs may be owned by another worker",
    "  --only CHECK     run only the named sub-check (repeatable). This exists so each sub-check can",
    "                   carry its own red/green fixture under tools/gate-fixtures/beta-readiness-*; a",
    "                   sub-check that can only run inside the full gate can never be proven able to fail.",
  ].join("\n");
}

type CliArgs = { strictReadme: boolean; only: string[]; help: boolean };

function parseArgs(argv: string[]): CliArgs | number {
  const parsed: CliArgs = {
    strictReadme: process.env.BETA_READINESS_STRICT_README === "1",
    only: [],
    help: false,
  };
  const errors: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") parsed.help = true;
    else if (arg === "--strict-readme") parsed.strictReadme = true;
    else if (arg === "--only") {
      const value = argv[index + 1];
      if (value === undefined || (value.startsWith("-") && value !== "-")) errors.push("argument --only: expected one argument");
      else { parsed.only.push(value); index++; }
    } else if (arg.startsWith("--only=")) parsed.only.push(arg.slice("--only=".length));
    else errors.push(`unrecognized arguments: ${arg}`);
  }
  if (errors.length) {
    console.error(usage());
    console.error(`beta-readiness-check: error: ${errors.join("; ")}`);
    return 2;
  }
  return parsed;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "number") return args;
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const checks: Record<CheckName, (reporter: Reporter) => void | Promise<void>> = {
    "detekt-budget": checkDetektBudget,
    "readme-sample": reporter => checkReadmeSamplePresence(reporter, args.strictReadme),
    "dependency-verification": checkDependencyVerification,
    "workflows": checkWorkflows,
    "generated-outputs": checkNoGeneratedOutputsTracked,
    "release-changelog": checkReleaseVersionAndChangelog,
    "lenient-codec": checkLenientCodecNotUsedForEncoding,
    "staging-fixture": checkLocalStagingSmokeFixture,
    "additional-gates": checkAdditionalGates,
  };
  const selected = args.only.length ? args.only : [...CHECK_NAMES];
  const unknown = selected.filter(name => !CHECK_NAMES.includes(name as CheckName));
  if (unknown.length) {
    console.error(`unknown --only check(s): ${unknown.join(", ")}; known: ${CHECK_NAMES.join(", ")}`);
    return 2;
  }

  const reporter = new Reporter();
  for (const name of CHECK_NAMES) {
    if (selected.includes(name)) await checks[name](reporter);
  }
  if (reporter.errors.length) {
    console.error(`\nbeta readiness failed: ${reporter.errors.length} error(s), ${reporter.warnings.length} warning(s)`);
    return 1;
  }
  console.log(`\nbeta readiness OK: 0 errors, ${reporter.warnings.length} warning(s)`);
  return 0;
}

main(process.argv.slice(2)).then(code => {
  process.exitCode = code;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
