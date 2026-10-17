import {existsSync, readFileSync, writeFileSync, mkdtempSync, readdirSync, statSync, lstatSync, rmSync} from "node:fs";
import {dirname, basename, extname, relative, isAbsolute} from "node:path";
import {tmpdir, homedir} from "node:os";
import {realPath} from "./path.ts";

export const ROOT = realPath(import.meta.dir, "../../..");
export type Event = Record<string, any>;
export const isObject = (v: unknown): v is Event => !!v && typeof v === "object" && !Array.isArray(v);
export const readText = (p: string) => readFileSync(p, "utf8").replace(/\r\n?/g, "\n");
export function readOrEmpty(p: string): string { try { return readText(p); } catch { return ""; } }
export const stem = (p: string) => basename(p, extname(p));
export const inside = (p: string, dir: string) => p === dir || p.startsWith(dir + "/");
export const display = (p: string) => inside(p, ROOT) ? relative(ROOT,p) : p;
export const eventCwd = (data: Event) => realPath(String(data.cwd || ROOT));
export const resolveEventPath = (raw: string, cwd: string) => isAbsolute(raw) ? realPath(raw) : realPath(cwd, raw);
export function rawFilePaths(input: unknown): string[] {
  if (!isObject(input)) return [];
  const paths = [input.file_path, input.notebook_path];
  if (Array.isArray(input.edits)) for (const e of input.edits) if (isObject(e)) paths.push(e.file_path);
  return paths.filter((p): p is string => typeof p === "string" && !!p);
}
/** List entry names without following symlinks before the caller filters them. */
export function listFiles(dir: string): string[] {
  try { return readdirSync(dir).sort().map(entry => dir + "/" + entry); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}
export function files(dir: string, recursive = false): string[] {
  const out: string[] = [];
  for (const p of listFiles(dir)) {
    const info = statSync(p);
    if (info.isFile()) out.push(p);
    else if (recursive && info.isDirectory() && !lstatSync(p).isSymbolicLink()) out.push(...files(p,true));
  }
  return out.sort();
}
export function tempFile(text: string, suffix: string): string {
  const dir = mkdtempSync(tmpdir() + "/aisdk-hook-");
  const p = dir + "/probe" + suffix; writeFileSync(p,text); return p;
}
export function cleanup(...paths: string[]) { for (const p of paths) rmSync(dirname(p), {recursive:true,force:true}); }
export class ProcessTimeout extends Error {}
export type Completed = {returncode: number; stdout: string; stderr: string};
export async function execute(argv: string[], opts: {cwd?:string; input?:string; timeout?:number; env?:Record<string,string|undefined>} = {}): Promise<Completed> {
  const child = Bun.spawn(argv, {cwd: opts.cwd, env: opts.env, stdin: opts.input === undefined ? "ignore" : new Blob([opts.input]), stdout:"pipe", stderr:"pipe"});
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  const capture = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const decoder = new TextDecoder();
    let text = "";
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) return text + decoder.decode();
        text += decoder.decode(value, {stream:true});
      }
    } finally { reader.releaseLock(); }
  };
  const completed = Promise.all([child.exited, capture(readers[0]), capture(readers[1])]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = opts.timeout ? new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Match subprocess.run: kill/reap only the immediate child. Descendants
      // may still own inherited pipe writers, so EOF cannot gate this deadline.
      child.kill("SIGKILL");
      for (const reader of readers) void reader.cancel().catch(() => {});
      reject(new ProcessTimeout("Command timed out"));
    }, opts.timeout);
  }) : undefined;
  try {
    const [returncode,stdout,stderr] = await (deadline ? Promise.race([completed, deadline]) : completed);
    return {returncode,stdout:stdout.replace(/\r\n?/g,"\n"),stderr:stderr.replace(/\r\n?/g,"\n")};
  } catch (error) {
    if (error instanceof ProcessTimeout) await child.exited;
    throw error;
  } finally {if(timer)clearTimeout(timer);}
}
export function astGrepBinary(includeProject = false): string | null {
  const candidates = includeProject ? [process.env.AG, ROOT+"/node_modules/.bin/ast-grep", Bun.which("ast-grep"), homedir()+"/.local/bin/ast-grep"] : [Bun.which("ast-grep"), homedir()+"/.local/bin/ast-grep"];
  return candidates.find(p => p && existsSync(p) && statSync(p).isFile()) || null;
}
/** argparse-style valued options: separate or equals form, with the last occurrence winning. */
export function option(args: string[], name: string, fallback?: string) {
  let value = fallback;
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "--") break;
    if (token.startsWith(name + "=")) value = token.slice(name.length + 1);
    else if (token === name) {
      const next = args[i + 1];
      const isOption = next !== undefined && next.length > 1 && next.startsWith("-") && !/^-(?:\p{Decimal_Number}+|\p{Decimal_Number}*\.\p{Decimal_Number}+)$/u.test(next);
      if (next === undefined || isOption) throw new Error(name + " requires a value");
      value = next;
      i++;
    }
  }
  return value;
}
export function positionals(args: string[], valued: string[] = []) {
  const out:string[]=[];for(let i=0;i<args.length;i++){if(valued.includes(args[i]))i++;else if(!args[i].startsWith("--"))out.push(args[i]);}return out;
}
