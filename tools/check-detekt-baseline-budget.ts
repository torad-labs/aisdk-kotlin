#!/usr/bin/env bun
/**
 * Fail when detekt-baseline.xml grows beyond the checked-in per-rule and total budget.
 * Native Bun port of tools/check-detekt-baseline-budget.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { baselineIds } from "./detekt-baseline-xml";

const COMMAND = "check-detekt-baseline-budget";

function usage(): string {
  return [
    `usage: ${COMMAND} [-h] [--baseline BASELINE] [--budget BUDGET] [--print-current]`,
    "",
    "Fail when detekt-baseline.xml grows beyond the checked-in budget.",
    "",
    "options:",
    "  -h, --help            show this help message and exit",
    "  --baseline BASELINE",
    "  --budget BUDGET",
    "  --print-current       print the current budget JSON and exit without enforcing it",
  ].join("\n");
}

type Args = { baseline: string; budget: string; printCurrent: boolean; help: boolean };

function parseArgs(argv: string[]): Args | number {
  const args: Args = {
    baseline: "detekt-baseline.xml",
    budget: "detekt-baseline-budget.json",
    printCurrent: false,
    help: false,
  };
  const errors: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      args.help = true;
    } else if (arg === "--print-current") {
      args.printCurrent = true;
    } else if (arg === "--baseline" || arg === "--budget") {
      const value = argv[i + 1];
      if (value === undefined || (value.startsWith("-") && value !== "-")) {
        errors.push(`argument ${arg}: expected one argument`);
      } else {
        i++;
        if (arg === "--baseline") args.baseline = value;
        else args.budget = value;
      }
    } else if (arg.startsWith("--baseline=")) {
      args.baseline = arg.slice("--baseline=".length);
    } else if (arg.startsWith("--budget=")) {
      args.budget = arg.slice("--budget=".length);
    } else {
      errors.push(`unrecognized arguments: ${arg}`);
    }
  }
  if (errors.length) {
    console.error(usage());
    console.error(`${COMMAND}: error: ${errors.join("; ")}`);
    return 2;
  }
  return args;
}

function pythonInt(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^[+-]?(?:\d(?:_?\d)*)$/.test(value.trim())) {
    return Number(value.trim().replaceAll("_", ""));
  }
  const type = value === undefined || value === null ? "NoneType" :
    Array.isArray(value) ? "list" :
    typeof value === "object" ? "dict" :
    typeof value === "boolean" ? "bool" :
    typeof value === "number" ? "float" : "str";
  throw new TypeError(`int() argument must be a string, a bytes-like object or a real number, not '${type}'`);
}

function pyRepr(value: unknown): string {
  if (value === undefined || value === null) return "None";
  if (typeof value === "string") return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
  return String(value);
}

function pythonPath(path: string): string {
  if (!path) return ".";
  const absolute = path.startsWith("/");
  const parts = path.split("/").filter(part => part !== "" && part !== ".");
  if (!parts.length) return absolute ? "/" : ".";
  return (absolute ? "/" : "") + parts.join("/");
}

async function loadActual(path: string): Promise<{ total: number; byRule: Record<string, number> }> {
  const absolute = resolve(process.cwd(), path);
  if (!existsSync(absolute)) throw new Error(`detekt baseline not found: ${pythonPath(path)}`);
  const ids = baselineIds(readFileSync(absolute));
  const counts = new Map<string, number>();
  for (const identifier of ids) {
    const rule = identifier.split(":", 1)[0];
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  const entries = [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { total: ids.length, byRule: Object.fromEntries(entries) };
}

function loadBudget(path: string): { total: number; byRule: Record<string, number> } {
  const absolute = resolve(process.cwd(), path);
  if (!existsSync(absolute)) throw new Error(`detekt baseline budget not found: ${pythonPath(path)}`);
  const data: unknown = JSON.parse(readFileSync(absolute, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TypeError("'list' object has no attribute 'get'");
  }
  const budget = data as Record<string, unknown>;
  if (budget.schemaVersion !== 1 && budget.schemaVersion !== true) {
    throw new Error(`unsupported budget schemaVersion in ${pythonPath(path)}: ${pyRepr(budget.schemaVersion)}`);
  }
  const byRuleValue = budget.byRule === undefined ? {} : budget.byRule;
  if (!byRuleValue || typeof byRuleValue !== "object" || Array.isArray(byRuleValue)) {
    throw new TypeError("'byRule' object is not iterable");
  }
  const byRule = Object.create(null) as Record<string, number>;
  for (const [key, value] of Object.entries(byRuleValue)) byRule[key] = pythonInt(value);
  if (!Object.hasOwn(budget, "total")) throw new Error("'total'");
  return { total: pythonInt(budget.total), byRule };
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (typeof parsed === "number") return parsed;
  if (parsed.help) {
    console.log(usage());
    return 0;
  }
  const actual = await loadActual(parsed.baseline);
  if (parsed.printCurrent) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      source: pythonPath(parsed.baseline),
      total: actual.total,
      byRule: actual.byRule,
    }, null, 2));
    return 0;
  }

  const budget = loadBudget(parsed.budget);
  const failures: string[] = [];
  if (actual.total > budget.total) failures.push(`total baseline entries grew: ${actual.total} > budget ${budget.total}`);
  for (const rule of [...new Set([...Object.keys(actual.byRule), ...Object.keys(budget.byRule)])].sort()) {
    const count = Object.hasOwn(actual.byRule, rule) ? actual.byRule[rule] : 0;
    const limit = Object.hasOwn(budget.byRule, rule) ? budget.byRule[rule] : 0;
    if (count > limit) failures.push(`${rule}: ${count} > budget ${limit}`);
  }
  if (failures.length) {
    console.error("detekt baseline budget exceeded:");
    for (const failure of failures) console.error(`  - ${failure}`);
    console.error("\nTo ratchet down after fixing issues, run:");
    console.error("  bun tools/check-detekt-baseline-budget.ts --print-current > detekt-baseline-budget.json");
    return 1;
  }
  console.log(`detekt baseline budget OK: ${actual.total}/${budget.total} entries`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`detekt baseline budget check failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
