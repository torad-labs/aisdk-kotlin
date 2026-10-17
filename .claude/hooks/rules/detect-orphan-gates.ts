#!/usr/bin/env bun
import {existsSync} from "node:fs";
import {relative,basename} from "node:path";
import {realPath} from "../lib/path.ts";
import {files,readText,option,isObject} from "../lib/runtime.ts";
const surfaces=[".claude/hooks/rules/ci-gate.sh",".github/workflows/ci.yml",".github/workflows/release.yml"];
export function candidatePaths(root:string){
  // During adjacent-file delivery Python is still active. Audit both extensions, but
  // treat a .py/.ts pair as one gate once its Bun counterpart exists.
  const rules=files(root+"/.claude/hooks/rules");
  return [...new Set([...rules.filter(p=>/^detect-.*\.(?:ts|py)$/.test(basename(p))&&(!p.endsWith(".py")||!existsSync(p.slice(0,-3)+".ts"))),...files(root+"/tools").filter(p=>/^(?:check-.*|.*-check(?:\.ts)?|run-.*-smoke(?:\.ts)?)$/.test(basename(p)))].map(p=>relative(root,p)))].sort();
}
export function readAllowlist(path:string):[Map<string,string>|null,string|null]{
  if(!existsSync(path))return [new Map(),null];
  let payload:any;try{payload=JSON.parse(readText(path));}catch(e){return [null,"cannot read allowlist: "+e];}
  if(!isObject(payload)||!Array.isArray(payload.entries))return [null,"allowlist must be an object with an entries list"];
  const out=new Map<string,string>();
  for(const [i,raw] of payload.entries.entries()){
    if(!isObject(raw))return [null,`entry ${i+1} must be an object`];
    if(typeof raw.path!=="string"||!raw.path.trim()||typeof raw.reason!=="string"||!raw.reason.trim())return [null,`entry ${i+1} needs non-empty path and reason`];
    if(out.has(raw.path))return [null,"duplicate allowlist entry for "+raw.path];out.set(raw.path,raw.reason);
  }return [out,null];
}
export function check(root:string,allow:Map<string,string>){
  const text=surfaces.filter(p=>existsSync(root+"/"+p)).map(p=>readText(root+"/"+p)).join("\n");
  const wired:string[]=[],allowed:string[]=[],orphaned:string[]=[];
  for(const rel of candidatePaths(root)){if(text.includes(rel))wired.push(rel);else if(allow.has(rel))allowed.push(rel);else orphaned.push(rel);}return {wired,allowed,orphaned};
}
export function main(args=process.argv.slice(2)){
  const root=realPath(option(args,"--root",process.cwd())!),path=realPath(option(args,"--allowlist",".claude/hooks/rules/orphan-gate-allowlist.json")!);
  const [allow,error]=readAllowlist(path);if(error){console.log("ORPHAN GATE DETECTOR ERROR: "+error);return 2;}
  const {wired,allowed,orphaned}=check(root,allow!);
  if(orphaned.length){console.log(`ORPHAN GATE DETECTOR FAIL: ${orphaned.length} unwired gate script(s)`);for(const p of orphaned)console.log("  - "+p+": wire into ci-gate.sh/ci.yml/release.yml or add an allowlist entry with reason");console.log(`(${wired.length} wired, ${allowed.length} allowlisted)`);return 1;}
  console.log(`orphan gate detector OK: ${wired.length} wired, ${allowed.length} allowlisted, 0 orphaned`);return 0;
}
if(import.meta.main)process.exitCode=main();
