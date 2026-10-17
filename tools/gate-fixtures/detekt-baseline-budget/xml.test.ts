import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { baselineIds } from "../../detekt-baseline-xml";

// Source-derived expectations, with no Python differential execution:
// tools/check-detekt-baseline-budget:21-24 uses root.findall(".//ID") and element.text.
// CPython Modules/_elementtree.c XMLParser.__init__ selects Expat namespace mode,
// SetDefaultHandlerExpand, no external resolver, and default parameter handling.
// CPython Modules/pyexpat.c PyUnknownEncodingHandler maps the 256-byte template.
const utf8 = (xml: string) => new TextEncoder().encode(xml);
const parse = (xml: string) => baselineIds(utf8(xml));

test.each([
  ["markup entity", `<!DOCTYPE r [<!ENTITY issue "<ID>Rule:One</ID><ID>Other:Two</ID>">]><r>&issue;</r>`, ["Rule:One", "Other:Two"]],
  ["nested general entities", `<!DOCTYPE r [<!ENTITY a "Rule"><!ENTITY b "&a;:One">]><r><ID>&b;</ID></r>`, ["Rule:One"]],
  ["unused internal parameter", `<!DOCTYPE r [<!ENTITY % p "<!ELEMENT r ANY>">]><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["internal parameter reference", `<!DOCTYPE r [<!ENTITY % p "<!ELEMENT r ANY>">%p;]><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["unused external parameter", `<!DOCTYPE r [<!ENTITY % p SYSTEM "file:///must-not-open">]><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["external parameter reference", `<!DOCTYPE r [<!ENTITY % p SYSTEM "file:///must-not-open">%p;]><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["unused external general entity", `<!DOCTYPE r [<!ENTITY e SYSTEM "file:///must-not-open">]><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["unused external subset", `<!DOCTYPE r SYSTEM "file:///must-not-open"><r><ID>Rule:One</ID></r>`, ["Rule:One"]],
  ["all descendant IDs", `<r><ManuallySuppressedIssues><ID>Suppressed:One</ID></ManuallySuppressedIssues><Other><ID>Other:One</ID></Other><ID/></r>`, ["Suppressed:One", "Other:One", ""]],
  ["exclude root ID", `<ID>Root:Excluded<ID>Child:Included</ID></ID>`, ["Child:Included"]],
  ["namespace identity", `<r xmlns="urn:r" xmlns:n="urn:n"><ID>Default:Excluded</ID><n:ID>Prefixed:Excluded</n:ID><box xmlns=""><ID>Plain:Included</ID></box></r>`, ["Plain:Included"]],
  ["text not itertext", `<r><ID>Before:<child>NotText</child>NotTail</ID><ID><child/>NotTail</ID></r>`, ["Before:", ""]],
  ["ignored comments and PIs", `<r><ID>Ru<!--ignored-->le<?ignored data?>:One</ID></r>`, ["Rule:One"]],
  ["CDATA and references", `<r><ID><![CDATA[A&B]]>&lt;&#58;&#x1f680;</ID></r>`, ["A&B<:🚀"]],
  ["newlines", "<r><ID>A\r\nB\rC</ID></r>", ["A\nB\nC"]],
  ["DTD default namespace", `<!DOCTYPE r [<!ATTLIST ID xmlns CDATA "urn:default">]><r><ID>Excluded</ID></r>`, []],
  ["entity introduces child", `<!DOCTYPE r [<!ENTITY child "<child/>">]><r><ID>Before:&child;NotTail</ID></r>`, ["Before:"]],
  ["large input has no new cap", `<r>${" ".repeat(65540)}<ID>Rule:One</ID></r>`, ["Rule:One"]],
] as const)("%s", (_name, xml, ids) => {
  expect(parse(xml)).toEqual(ids);
});

test("nested matching IDs retain their own text", () => {
  // End callbacks return inner IDs first, but the budget groups them as a multiset.
  expect(parse("<r><ID>Outer:<ID>Inner:One</ID>Tail</ID></r>").sort()).toEqual(["Inner:One", "Outer:"]);
});

test.each([
  ["adjacent attributes", `<r><ID a="x"b="y">Rule:One</ID></r>`],
  ["duplicate attribute", `<r a="x" a="y"/>`],
  ["duplicate expanded attribute", `<r xmlns:a="urn:x" xmlns:b="urn:x" a:k="1" b:k="2"/>`],
  ["unbound namespace", `<r><n:ID>Rule:One</n:ID></r>`],
  ["mismatched tags", `<r><ID>Rule:One</r>`],
  ["extra root", `<r/><r/>`],
  ["invalid comment", `<r><!-- a--b --></r>`],
  ["invalid character reference", `<r><ID>&#0;</ID></r>`],
  ["undefined entity", `<r><ID>&unknown;</ID></r>`],
  ["external entity in attribute", `<!DOCTYPE r [<!ENTITY e SYSTEM "file:///must-not-open">]><r a="&e;"/>`],
  ["recursive internal entity", `<!DOCTYPE r [<!ENTITY e "&e;">]><r>&e;</r>`],
  ["unclosed document", `<r><ID>Rule:One</ID>`],
] as const)("reject %s", (_name, xml) => {
  expect(() => parse(xml)).toThrow();
});

test("malformed input keeps Expat line and zero-based column", () => {
  expect(() => parse("<r>\n<ID a=\"x\"b=\"y\"/>\n</r>")).toThrow("not well-formed (invalid token): line 2, column 9");
});

test("default parameter mode does not invent general declarations", () => {
  expect(() => parse(`<!DOCTYPE r [<!ENTITY % defs "<!ENTITY issue '<ID>NotDeclared</ID>'>">%defs;]><r>&issue;</r>`))
    .toThrow("undefined entity &issue;");
});

test("external entity reference fails instead of becoming empty text", () => {
  expect(() => parse(`<!DOCTYPE r [<!ENTITY e SYSTEM "file:///must-not-open">]><r><ID>&e;</ID></r>`))
    .toThrow("undefined entity &e;");
});

test.each([
  ["ISO-8859-1", 0x80, "\u0080"],
  ["latin1", 0x80, "\u0080"],
  ["windows-1252", 0x80, "€"],
  ["ISO-8859-2", 0xa1, "Ą"],
  ["CP437", 0x82, "é"],
  ["ibm437", 0x82, "é"],
  ["mac_roman", 0x8e, "é"],
  ["palmos", 0x8e, "♣"],
  ["unicode_escape", 0x80, "\u0080"],
  ["raw_unicode_escape", 0x80, "\u0080"],
  ["charmap", 0x80, "\u0080"],
] as const)("source-derived %s byte map", (encoding, byte, expected) => {
  const head = utf8(`<?xml version="1.0" encoding="${encoding}"?><r><ID>`);
  const tail = utf8("</ID></r>");
  expect(baselineIds(new Uint8Array([...head, byte, ...tail]))).toEqual([expected]);
});

test.each(["UTF_8", "utf_8_sig", "iso2022_jp", "iso2022_jp_2", "iso2022_jp_ext"])("%s template accepts ASCII", encoding => {
  expect(parse(`<?xml version="1.0" encoding="${encoding}"?><r><ID>Rule:One</ID></r>`)).toEqual(["Rule:One"]);
});

test.each(["UTF-16", "UTF-16LE", "UTF-16BE"])("raw %s bytes", encoding => {
  const source = `<?xml version="1.0" encoding="${encoding}"?><r><ID>R🚀:é</ID></r>`;
  const bytes = Buffer.from(source, "utf16le");
  if (encoding === "UTF-16BE") bytes.swap16();
  expect(baselineIds(encoding === "UTF-16" ? Buffer.concat([Buffer.from([0xff, 0xfe]), bytes]) : bytes)).toEqual(["R🚀:é"]);
});

test("UTF-8 BOM and multibyte text", () => {
  expect(baselineIds(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8("<r><ID>🚀:é</ID></r>")]))).toEqual(["🚀:é"]);
});

test.each([
  ["undefined CP1252 byte", new Uint8Array([...utf8('<?xml version="1.0" encoding="CP1252"?><r>'), 0x81, ...utf8("</r>")])],
  ["invalid UTF-8", new Uint8Array([...utf8("<r>"), 0xff, ...utf8("</r>")])],
  ["truncated UTF-16", new Uint8Array([0xff, 0xfe, 0x3c])],
] as const)("reject %s", (_name, bytes) => {
  expect(() => baselineIds(bytes)).toThrow();
});

test("maps violating Expat's encoding constraints remain rejected", () => {
  // mac_farsi.py maps both 0x24 and 0xA4 to '$'. Expat forbids duplicate
  // encodings of a Unicode scalar, even if a document uses only ASCII.
  expect(() => parse('<?xml version="1.0" encoding="mac_farsi"?><r/>')).toThrow("unknown encoding: line");
});

test("unknown codec and multibyte unknown-codec failures", () => {
  expect(() => parse('<?xml version="1.0" encoding="no-such-codec"?><r/>')).toThrow("unknown encoding: no-such-codec");
  expect(() => parse('<?xml version="1.0" encoding="shift_jis"?><r/>')).toThrow("multi-byte encodings are not supported");
  expect(() => parse('<?xml version="1.0" encoding="base64"?><r/>')).toThrow("'base64' is not a text encoding");
  expect(() => parse('<?xml version="1.0" encoding="idna"?><r/>')).toThrow("Unsupported error handling: replace");
  expect(() => parse('<?xml version="1.0" encoding="undefined"?><r/>')).toThrow("undefined encoding");
});

test("CLI counts expanded entities, excludes qualified IDs, preserves budgets and never opens an external FIFO", () => {
  const dir = mkdtempSync(join(tmpdir(), "detekt-expat-"));
  const checker = resolve(import.meta.dir, "../../check-detekt-baseline-budget.ts");
  const baseline = join(dir, "baseline.xml");
  const budget = join(dir, "budget.json");
  const fifo = join(dir, "external.xml");
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, checker, "--baseline", baseline, ...args], {
    stdout: "pipe", stderr: "pipe", timeout: 3000,
  });
  try {
    writeFileSync(baseline, `<!DOCTYPE r [<!ENTITY issue "<ID>Rule:One</ID>">]><r xmlns:n="urn:n">&issue;<n:ID>Excluded</n:ID><Other><ID>Other:Two</ID></Other></r>`);
    const printed = run("--print-current");
    expect(printed.exitCode).toBe(0);
    expect(JSON.parse(printed.stdout.toString())).toEqual({
      schemaVersion: 1, source: baseline, total: 2, byRule: { Other: 1, Rule: 1 },
    });
    writeFileSync(budget, JSON.stringify({ schemaVersion: 1, total: 2, byRule: { Other: 1, Rule: 1 } }));
    const matching = run("--budget", budget);
    expect(matching.exitCode).toBe(0);
    expect(matching.stdout.toString()).toBe("detekt baseline budget OK: 2/2 entries\n");
    writeFileSync(budget, JSON.stringify({ schemaVersion: 1, total: 0, byRule: {} }));
    const exceeded = run("--budget", budget);
    expect(exceeded.exitCode).toBe(1);
    expect(exceeded.stderr.toString()).toContain("total baseline entries grew: 2 > budget 0");
    expect(exceeded.stderr.toString()).toContain("Rule: 1 > budget 0");
    expect(exceeded.stderr.toString()).toContain("bun tools/check-detekt-baseline-budget.ts --print-current");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    writeFileSync(baseline, `<!DOCTYPE r [<!ENTITY e SYSTEM "${fifo}">]><r><ID>&e;</ID></r>`);
    const external = run("--print-current");
    // An attempted local open would block: the FIFO has no writer.
    expect(external.exitCode).toBe(1);
    expect(external.stderr.toString()).toContain("undefined entity &e;");
    expect(external.stdout.toString()).toBe("");
    writeFileSync(baseline, `<!DOCTYPE r SYSTEM "${fifo}" [<!ENTITY % p SYSTEM "${fifo}">%p;]><r><ID>Rule:One</ID></r>`);
    const unusedExternal = run("--print-current");
    expect(unusedExternal.exitCode).toBe(0);
    expect(JSON.parse(unusedExternal.stdout.toString()).byRule).toEqual({ Rule: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("importing the checker has no CLI side effects", () => {
  const checker = resolve(import.meta.dir, "../../check-detekt-baseline-budget.ts");
  const result = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(checker)});`, "--baseline", "/must-not-read"], {
    stdout: "pipe", stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr.toString()).toBe("");
});

test("parser and callbacks are released across success and failure", () => {
  for (let i = 0; i < 25; i++) {
    expect(() => parse("<r>")).toThrow();
    expect(parse("<r><ID>Rule:One</ID></r>")).toEqual(["Rule:One"]);
  }
});
