#!/usr/bin/env bun
/**
 * Keep Gradle verification metadata free of versions a security pin superseded.
 * Native Bun port of tools/check-verification-metadata-pins.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const CATALOG = resolve(REPO, "gradle/libs.versions.toml");
const METADATA = resolve(REPO, "gradle/verification-metadata.xml");
const BUILD_FILE = resolve(REPO, "build.gradle.kts");
const COMPONENT_OPEN_RE = /<component\s+([^>]*?)\/?\s*>/g;
const ATTR_RE = /([\w:-]+)\s*=\s*"([^"]*)"/g;
const FORCE_BLOCK_RE = /configurations\.all\s*\{.*?resolutionStrategy\s*\{.*?force\s*\((.*?)\)\s*\}/s;
const LIBS_REF_RE = /libs\.([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)/g;

class CliFailure extends Error {}

function readText(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

function pinnedAliases(): string[] {
  const text = readText(BUILD_FILE);
  const block = FORCE_BLOCK_RE.exec(text);
  if (!block) {
    throw new CliFailure(
      `${BUILD_FILE}: could not find the ` + "`configurations.all { resolutionStrategy { force(...) } }`" +
      ` block. That block defines which modules this gate checks, so failing to read it would silently check NOTHING. Fix this parser rather than dropping the gate.`,
    );
  }
  const aliases = [...block[1].matchAll(LIBS_REF_RE)].map(match => match[1].replaceAll(".", "-"));
  if (!aliases.length) {
    throw new CliFailure(
      `${BUILD_FILE}: the configurations.all force(...) block names no ` + "`libs.`" +
      ` references. An empty pinned set makes this gate vacuously green.`,
    );
  }
  return aliases;
}

function pinnedModules(): Map<string, string> {
  const text = readText(CATALOG);
  const versionsSection = text.split("[libraries]", 1)[0];
  const versions = new Map<string, string>();
  for (const match of versionsSection.matchAll(/^\s*([\w.-]+)\s*=\s*"([^"]+)"/gm)) {
    versions.set(match[1], match[2]);
  }
  const libraries = new Map<string, [string, string]>();
  for (const match of text.matchAll(/^\s*([\w.-]+)\s*=\s*\{\s*module\s*=\s*"([^"]+)"\s*,\s*version\.ref\s*=\s*"([^"]+)"/gm)) {
    libraries.set(match[1], [match[2], match[3]]);
  }
  const out = new Map<string, string>();
  for (const alias of pinnedAliases()) {
    const entry = libraries.get(alias);
    if (!entry) {
      throw new CliFailure(
        `${CATALOG}: no [libraries] entry '${alias}', but build.gradle.kts forces it. The verification-metadata pin gate cannot check a module it cannot resolve. Fix the catalog rather than dropping the force.`,
      );
    }
    const [module, ref] = entry;
    const version = versions.get(ref);
    if (version === undefined) throw new CliFailure(`${CATALOG}: '${alias}' references missing version '${ref}'.`);
    const separator = module.indexOf(":");
    const group = separator < 0 ? module : module.slice(0, separator);
    const name = separator < 0 ? "" : module.slice(separator + 1);
    out.set(`${group}\u0000${name}`, version);
  }
  return out;
}

type Component = { group: string; name: string; version: string; start: number; end: number };

function componentSpans(text: string): Component[] {
  const spans: Component[] = [];
  for (const match of text.matchAll(COMPONENT_OPEN_RE)) {
    const attributes = new Map<string, string>();
    for (const attr of match[1].matchAll(ATTR_RE)) attributes.set(attr[1], attr[2]);
    const group = attributes.get("group");
    const name = attributes.get("name");
    const version = attributes.get("version");
    if (!group || !name || !version) {
      throw new CliFailure(
        `gradle/verification-metadata.xml: <component> element without group/name/version attributes: ${match[0].slice(0, 120)}`,
      );
    }
    const closeAt = text.indexOf("</component>", match.index! + match[0].length);
    if (closeAt < 0) throw new Error("substring not found");
    const closeEnd = closeAt + "</component>".length;
    const start = text.lastIndexOf("\n", match.index!) + 1;
    const end = closeEnd + (text[closeEnd] === "\n" ? 1 : 0);
    spans.push({ group, name, version, start, end });
  }
  return spans;
}

function main(argv: string[]): number {
  const prune = argv.includes("--prune");
  const pins = pinnedModules();
  let text = readText(METADATA);
  const components = componentSpans(text);
  if (!components.length) {
    console.error(
      "gradle/verification-metadata.xml: parsed ZERO <component> entries. " +
      "This gate passes by finding nothing, so a file it cannot read is indistinguishable from a clean one — refusing to report OK. Check whether the component-element format changed.",
    );
    return 1;
  }

  const stale = components.filter(component =>
    pins.has(`${component.group}\u0000${component.name}`) &&
    component.version !== pins.get(`${component.group}\u0000${component.name}`),
  );
  if (!stale.length) {
    console.log(`verification-metadata pins OK: ${pins.size} pinned modules, no superseded versions recorded`);
    return 0;
  }

  for (const component of stale) {
    console.log(
      `  stale: ${component.group}:${component.name}:${component.version} ` +
      `(pinned to ${pins.get(`${component.group}\u0000${component.name}`)})`,
    );
  }
  if (!prune) {
    console.error(
      `\ngradle/verification-metadata.xml records ${stale.length} version(s) that a security pin has superseded.\n` +
      "A scanner reading this file reports them as vulnerabilities in this project.\n" +
      "Run: bun tools/check-verification-metadata-pins.ts --prune",
    );
    return 1;
  }

  for (const component of [...stale].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, component.start) + text.slice(component.end);
  }
  writeFileSync(METADATA, text, "utf8");
  console.log(`\npruned ${stale.length} superseded component entries`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (error instanceof CliFailure) console.error(error.message);
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
