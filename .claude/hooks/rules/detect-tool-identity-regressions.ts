#!/usr/bin/env bun
import {statSync} from "node:fs";
import {files,readText,positionals} from "../lib/runtime.ts";
const sourceSets=new Set(["commonMain","jvmMain","jvmAndAndroidMain","androidMain","nativeMain"]);
const collapse:[string,RegExp][]=[
  ["associateBy(toolCallId) collapses duplicate tool-call occurrences",/\.associateBy\s*\{[^}\n]*toolCallId[^}\n]*}/],
  ["toSet(toolCallId) collapses duplicate tool-call occurrences",/(?:toolCallId[^;\n]*\.toSet\(\)|\.map(?:NotNull)?\s*\{[^}\n]*toolCallId[^}\n]*}\.toSet\(\))/]
];
export function riskyDeclaration(line:string){
  const m=line.match(/\b(?:val|var)\s+([A-Za-z][A-Za-z0-9_]*)\s*=\s*(mutableMapOf|linkedMapOf|hashMapOf|mutableSetOf|linkedSetOf)<([^>\n]*)>\(/);if(!m)return null;
  const [,name,factory,types]=m;
  if(!["ToolCallId","toolCallId","ByCallId","byCallId","ToolCalls","ToolResults"].some(h=>name.includes(h))||["Count","Counts","Ordinal","Ordinals","Occurrence","Occurrences"].some(h=>name.includes(h)))return null;
  if(factory.endsWith("SetOf"))return `${factory} named ${name} stores raw tool-call ids as identity`;
  if(["List","Set","Collection","Deque","Queue"].some(h=>types.includes(h)))return null;
  return `${factory} named ${name} stores one value per raw tool-call id`;
}
export function scanFile(path:string){
  const findings:{path:string;line_number:number;reason:string;line:string}[]=[];
  for(const [i,raw] of readText(path).split("\n").entries()){
    const line=raw.split("//",1)[0],reasons=collapse.filter(([,p])=>p.test(line)).map(([r])=>r),decl=riskyDeclaration(line);if(decl)reasons.push(decl);
    for(const reason of reasons)findings.push({path,line_number:i+1,reason,line:raw.trim()});
  }return findings;
}
export function main(args=process.argv.slice(2)){
  const root=positionals(args)[0]||"src/commonMain/kotlin";
  let single=false;try{single=statSync(root).isFile();}catch{}
  const targets=single?[root]:files(root,true).filter(p=>p.endsWith(".kt")&&p.split("/").some(s=>sourceSets.has(s)));
  const found=targets.flatMap(scanFile);
  if(!found.length){console.log("tool identity gate OK: no raw toolCallId occurrence-collapse patterns");return 0;}
  console.log(`TOOL IDENTITY GATE FAILED: ${found.length} risky raw toolCallId identity pattern(s):`);
  for(const f of found){console.log(`  - ${f.path}:${f.line_number}: ${f.reason}`);console.log("      "+f.line);}
  console.log("\nUse occurrence-indexed lists or explicit approval ids; do not key unique state by provider toolCallId alone.");
  return args.includes("--check")?1:0;
}
if(import.meta.main)process.exitCode=main();
