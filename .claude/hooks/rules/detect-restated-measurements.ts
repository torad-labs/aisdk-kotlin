#!/usr/bin/env bun
import {existsSync} from "node:fs";
import {relative,extname} from "node:path";
import {realPath} from "../lib/path.ts";
import {files,readText,isObject,option} from "../lib/runtime.ts";
export type Hit={path:string;line:number;kind:string;literal:string;text:string};
export type AllowEntry={path:string;literal:string;lineContains:string;reason:string};
const patterns:[string,RegExp][]=[
  ["percent",/(?<![\p{L}\p{N}_.])\p{Decimal_Number}{1,3}\.\p{Decimal_Number}{1,2}%/gu],
  ["seconds",/(?<![\p{L}\p{N}_.])\p{Decimal_Number}+(?:\.\p{Decimal_Number}+)?s(?![\p{L}\p{N}_])/gu],
  ["milliseconds",/(?<![\p{L}\p{N}_.])\p{Decimal_Number}+(?:\.\p{Decimal_Number}+)?\s*(?:ms|milliseconds)(?![\p{L}\p{N}_])/gu],
  ["seconds-word",/(?<![\p{L}\p{N}_.])\p{Decimal_Number}+(?:\.\p{Decimal_Number}+)?\s+seconds(?![\p{L}\p{N}_])/gu],
  ["tokens",/(?<![\p{L}\p{N}_.])\p{Decimal_Number}[\p{Decimal_Number},]*\s+(?:input\s+tokens|output\s+tokens|tokens)(?![\p{L}\p{N}_])/gu],
  ["coverage-counts",/(?<![\p{L}\p{N}_])covered\s*=\s*\p{Decimal_Number}[\p{Decimal_Number},]*\s+total\s*=\s*\p{Decimal_Number}[\p{Decimal_Number},]*(?![\p{L}\p{N}_])/gu],
  ["coverage-triple",/(?<![\p{L}\p{N}_])(?:line|lines|instruction|instructions|branch|branches)\s*[:=]\s*\p{Decimal_Number}{1,3}\.\p{Decimal_Number}{1,2}%/gu]
];
export function targetFiles(root:string){
  return [...new Set([...["CHANGELOG.md","INTERFACE_CONTRACT.md","CLAUDE.md"].map(p=>root+"/"+p).filter(existsSync),...files(root+"/docs").filter(p=>p.endsWith(".md")),...files(root+"/dev/campaigns").filter(p=>p.endsWith(".toml"))])].sort();
}
export function candidateLines(path:string):[number,string][]{
  const out:[number,string][]=[],toml=extname(path)===".toml";let fence=false;
  for(const [i,line] of readText(path).split("\n").entries()){
    const s=line.trimStart();
    if(toml){if(!line.trim()||s.startsWith("#"))out.push([i+1,line]);else break;}
    else if(s.startsWith("```")||s.startsWith("~~~"))fence=!fence;else if(!fence)out.push([i+1,line]);
  }return out;
}
export function detect(root:string,allow:AllowEntry[]){
  const hits:Hit[]=[];let allowlisted=0;
  for(const p of targetFiles(root))for(const [lineNumber,line] of candidateLines(p)){
    const s=line.trimStart();if(s.startsWith("note = ")||s.startsWith("reconcile = ")||(s.startsWith(">")&&(s.includes("note =")||s.includes("reconcile =")))||(s.startsWith("# [")&&s.includes(" done:")))continue;
    const spans=[...line.matchAll(/\[meas:\s*[A-Za-z0-9_.-]+\s*\]/g)].map(m=>[m.index!,m.index!+m[0].length]);
    for(const [kind,pattern] of patterns)for(const m of line.matchAll(pattern)){
      if(spans.some(([start,end])=>m.index!>=start&&m.index!+m[0].length<=end))continue;
      const hit={path:relative(root,p),line:lineNumber,kind,literal:m[0],text:line.trimEnd()};
      if(kind==="seconds"&&["400s","401s","403s","404s","500s"].includes(hit.literal))continue;
      if(allow.some(e=>e.path===hit.path&&e.literal===hit.literal&&hit.text.includes(e.lineContains)))allowlisted++;else hits.push(hit);
    }
  }return {hits,allowlisted};
}
export function readAllowlist(path:string):[AllowEntry[]|null,string|null]{
  if(!existsSync(path))return [[],null];let payload:any;try{payload=JSON.parse(readText(path));}catch(e){return [null,"cannot read allowlist: "+e];}
  if(!isObject(payload)||!Array.isArray(payload.entries))return [null,"allowlist must be an object with an entries list"];
  const out:AllowEntry[]=[];
  for(const [i,e] of payload.entries.entries()){
    if(!isObject(e))return [null,`allowlist entry ${i+1} must be an object`];
    if(!["path","literal","lineContains","reason"].every(k=>typeof e[k]==="string"&&e[k].trim()))return [null,`allowlist entry ${i+1} needs path, literal, lineContains, and reason`];
    out.push(e as AllowEntry);
  }return [out,null];
}
export function main(args=process.argv.slice(2)){
  const root=realPath(option(args,"--root",process.cwd())!),path=realPath(option(args,"--allowlist",".claude/hooks/rules/restated-measurements-allowlist.json")!),[allow,error]=readAllowlist(path);
  if(error){console.log("RESTATED MEASUREMENTS DETECTOR ERROR: "+error);return 2;}
  const {hits,allowlisted}=detect(root,allow!);
  console.log(`restated measurement warning report: ${hits.length} warning(s), ${allowlisted} allowlisted`);
  for(const h of hits.slice(0,20)){console.log(`  ${h.path}:${h.line}: ${h.literal} [${h.kind}]`);console.log("    "+h.text.trim());}
  if(hits.length>20)console.log(`  ... ${hits.length-20} more warning(s)`);
  return args.includes("--check")&&hits.length?1:0;
}
if(import.meta.main)process.exitCode=main();
