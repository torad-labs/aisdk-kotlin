#!/usr/bin/env bun
/**
 * Smart codemod: replace `else` in sealed when-expressions with explicit cases.
 * Native Bun port of dev/codemods/fix_sealed_when.py.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { astGrepBinary, execute } from "../../.claude/hooks/lib/runtime.ts";

const SEALED_RULE = ".rules/kotlin/ast-grep/rules-style/no-else-in-sealed-when.yaml";

type AstMatch = {
  file: string;
  text: string;
  range: { start: { line: number } };
};
type FixInfo = {
  file: string;
  start_line: number;
  base_type: string;
  handled: string[];
  missing: string[];
  else_line: number;
  else_text: string;
};

function pyQuote(value: string): string {
  return "'" + value.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'";
}
function pyList(values: string[]): string {
  return "[" + values.map(pyQuote).join(", ") + "]";
}
function requireArray(value: unknown, command: string): AstMatch[] {
  if (!Array.isArray(value)) throw new Error(`${command} returned JSON that is not an array`);
  return value as AstMatch[];
}

async function runAstGrepJson(ruleYaml: string, target: string): Promise<AstMatch[]> {
  const binary = astGrepBinary(true);
  if (!binary) throw new Error("ast-grep executable not found; install the project dependency or add ast-grep to PATH");
  const result = await execute([binary, "scan", "--inline-rules", ruleYaml, "--json=compact", target]);
  if (!result.stdout.trim()) return [];
  return requireArray(JSON.parse(result.stdout), "ast-grep scan");
}

async function findSealedWhenViolations(target: string): Promise<AstMatch[]> {
  const binary = astGrepBinary(true);
  if (!binary) throw new Error("ast-grep executable not found; install the project dependency or add ast-grep to PATH");
  const result = await execute([binary, "scan", "--rule", SEALED_RULE, "--json=compact", target]);
  if (!result.stdout.trim()) return [];
  return requireArray(JSON.parse(result.stdout), "ast-grep scan");
}

function extractWhenSubjectType(whenText: string): string | null {
  const isChecks = [...whenText.matchAll(/\bis\s+([\p{L}\p{N}_.]+)/gu)].map(match => match[1]);
  for (const check of isChecks) {
    if (check.includes(".")) return check.slice(0, check.lastIndexOf("."));
  }
  return null;
}

function extractHandledCases(whenText: string, baseType: string): string[] {
  const escaped = baseType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const qualified = [...whenText.matchAll(new RegExp(`\\bis\\s+${escaped}\\.([\\p{L}\\p{N}_]+)`, "gu"))]
    .map(match => match[1]);
  const bare = [...whenText.matchAll(/\bis\s+([\p{L}\p{N}_]+)\s*(?:->|,)/gu)].map(match => match[1]);
  return [...new Set([...qualified, ...bare.filter(name => name !== baseType)])].sort();
}

async function findSealedDeclarationFile(sealedClassName: string): Promise<string | null> {
  if (!/^[\p{L}\p{N}_]+$/u.test(sealedClassName)) return null;
  const rule = [
    "id: find-sealed-decl",
    "language: kotlin",
    "rule:",
    "  kind: class_declaration",
    "  all:",
    "    - has:",
    "        kind: type_identifier",
    `        regex: '^${sealedClassName}$'`,
    "    - has:",
    "        kind: modifiers",
    "        has: {kind: class_modifier, regex: '^sealed$'}",
  ].join("\n") + "\n";
  const matches = await runAstGrepJson(rule, "src/");
  if (!matches.length) return null;
  const files = new Set(matches.map(match => match.file));
  if (files.size > 1) {
    console.log(`  UNRESOLVED: sealed '${sealedClassName}' declared in multiple files; refusing`);
    return null;
  }
  return matches[0].file;
}

async function findSealedClassCases(sealedClassName: string): Promise<string[]> {
  const sealedFile = await findSealedDeclarationFile(sealedClassName);
  if (sealedFile === null) return [];
  console.log(`  Found sealed declaration in: ${sealedFile}`);
  const rule = [
    "id: find-subclasses",
    "language: kotlin",
    "rule:",
    "  any:",
    "    - kind: class_declaration",
    "    - kind: object_declaration",
    "  has:",
    "    kind: delegation_specifier",
    "    stopBy: end",
    "    has:",
    "      kind: type_identifier",
    `      regex: '^${sealedClassName}$'`,
    "      stopBy: end",
  ].join("\n") + "\n";
  const cases: string[] = [];
  for (const match of await runAstGrepJson(rule, sealedFile)) {
    const name = /(?:class|object|interface)\s+([\p{L}\p{N}_]+)/u.exec(match.text);
    if (!name || name[1] === sealedClassName) continue;
    const generic = new RegExp(`(?:class|object|interface)\\s+${name[1]}\\s*<`, "u").test(match.text);
    cases.push(generic ? `${name[1]}<*>` : name[1]);
  }
  return [...new Set(cases)].sort();
}

function findElseBranch(whenText: string): [number, string] | null {
  for (const [i, line] of whenText.split("\n").entries()) {
    if (/^\s*else\s*->/.test(line)) return [i, line.trim()];
  }
  return null;
}

function generateReplacement(missingCases: string[], baseType: string, elseAction: string, indent: string): string {
  const arrow = elseAction.lastIndexOf("->");
  const action = arrow >= 0 ? elseAction.slice(arrow + 2).trim() : "Unit";
  return missingCases.map(name => `${indent}is ${baseType}.${name} -> ${action}`).join("\n");
}

async function processViolation(match: AstMatch): Promise<FixInfo | null> {
  const filePath = match.file;
  const whenText = match.text;
  const startLine = match.range.start.line;
  const baseType = extractWhenSubjectType(whenText);
  if (!baseType) {
    console.log(`  UNRESOLVED: no qualified ` + "`is Type.Case`" + ` to infer the sealed type from in ${filePath}:${startLine + 1} — not rewritten`);
    return null;
  }
  const elseInfo = findElseBranch(whenText);
  if (!elseInfo) {
    console.log(`  UNRESOLVED: no else branch located in ${filePath}:${startLine + 1}`);
    return null;
  }
  const [elseRelativeLine, elseText] = elseInfo;
  if (elseText.trimEnd().endsWith("{")) {
    console.log(`  SKIP: block-bodied else branch at ${filePath}:${startLine + elseRelativeLine + 1} — rewriting only its first line would orphan the body; fix by hand`);
    return null;
  }

  const handled = extractHandledCases(whenText, baseType);
  console.log(`  Type: ${baseType}, handled: ${pyList(handled)}`);
  const allCases = await findSealedClassCases(baseType);
  if (!allCases.length) {
    console.log(`  UNRESOLVED: no subclasses found for sealed '${baseType}' — not rewritten`);
    return null;
  }
  console.log(`  All cases: ${pyList(allCases)}`);
  const handledBases = new Set(handled.map(name => name.split("<", 1)[0]));
  const missing = allCases.filter(name => !handledBases.has(name.split("<", 1)[0]));
  console.log(`  Missing: ${pyList(missing)}`);
  if (!missing.length) {
    console.log("  SKIP: no missing cases");
    return null;
  }
  return {
    file: filePath,
    start_line: startLine + 1,
    base_type: baseType,
    handled,
    missing,
    else_line: startLine + elseRelativeLine + 1,
    else_text: elseText,
  };
}

function applyFix(fix: FixInfo, write: boolean): boolean {
  const lines = readFileSync(fix.file, "utf8").replace(/\r\n?/g, "\n").split("\n");
  const elseLineIndex = fix.else_line - 1;
  const elseLine = lines[elseLineIndex];
  if (elseLine === undefined) throw new Error(`else branch line ${fix.else_line} is outside ${fix.file}`);
  const indent = /^ */.exec(elseLine)![0];
  const replacement = generateReplacement(fix.missing, fix.base_type, fix.else_text, indent);
  console.log(`\n  Replace line ${fix.else_line}:`);
  console.log(`    OLD: ${elseLine.trim()}`);
  console.log(`    NEW:\n${replacement}`);
  if (write) {
    lines[elseLineIndex] = replacement;
    writeFileSync(fix.file, lines.join("\n"), "utf8");
  }
  return true;
}

async function main(argv: string[]): Promise<number> {
  const checkOnly = argv.includes("--check");
  const dryRun = argv.includes("--dry-run") || argv.includes("-n");
  const targetArgs = argv.filter(arg => !arg.startsWith("-"));
  const target = targetArgs.length ? targetArgs[targetArgs.length - 1] : "src/";
  const mode = checkOnly ? "CHECK: " : dryRun ? "DRY RUN: " : "";
  console.log(`${mode}Searching for sealed when violations in ${target}...`);

  const matches = await findSealedWhenViolations(target);
  console.log(`Found ${matches.length} violations\n`);
  const fixes: FixInfo[] = [];
  for (const [index, match] of matches.entries()) {
    console.log(`[${index + 1}/${matches.length}] ${match.file}:${match.range.start.line + 1}`);
    const fix = await processViolation(match);
    if (fix) fixes.push(fix);
  }
  if (!fixes.length) {
    console.log("\nsealed-when codemod: nothing to rewrite");
    return 0;
  }

  const verb = checkOnly || dryRun ? "Would apply" : "Applying";
  console.log(`\n${verb} ${fixes.length} fixes`);
  const originals = new Map(fixes.map(fix => [
    fix.file,
    readFileSync(fix.file, "utf8").replace(/\r\n?/g, "\n"),
  ]));
  for (const fix of fixes) applyFix(fix, !dryRun);
  if (checkOnly) {
    for (const [file, contents] of originals) writeFileSync(file, contents, "utf8");
    console.log("\nCHECK: tree restored; rewrite these by review, not by staging codemod output");
  }
  return checkOnly || dryRun ? 1 : 0;
}

main(process.argv.slice(2)).then(code => {
  process.exitCode = code;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
