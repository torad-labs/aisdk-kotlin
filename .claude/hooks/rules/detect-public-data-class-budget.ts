#!/usr/bin/env bun
import {existsSync,writeFileSync,statSync} from "node:fs";
import {isAbsolute,relative} from "node:path";
import {homedir} from "node:os";
import {realPath} from "../lib/path.ts";
import {ROOT,readText,isObject,execute,option,positionals,inside} from "../lib/runtime.ts";
const BUDGET_KEY="publicDataClassesCommonMain",TRACKED_KEY="trackedPublicDataClassesCommonMain";
export type DataClassDeclaration={symbol:string;line:number};
export function astGrepBinary(){
  return [ROOT+"/node_modules/.bin/ast-grep",Bun.which("ast-grep"),homedir()+"/.local/bin/ast-grep"].find(p=>p&&existsSync(p)&&statSync(p).isFile()&&(statSync(p).mode&0o111))||null;
}
export async function collectPublicDataClasses(root:string,rule=import.meta.dir+"/public-abi-data-class.yaml",binary=astGrepBinary()):Promise<DataClassDeclaration[]>{
  if(!binary)throw new Error("ast-grep not found");if(!existsSync(rule)||!statSync(rule).isFile())throw new Error("measurement rule not found: "+rule);
  root=realPath(root);const r=await execute([binary,"scan","--rule",rule,root,"--json=compact"]);
  if(![0,1].includes(r.returncode))throw new Error(`ast-grep scan failed with exit ${r.returncode}: ${r.stderr.trim()}`);
  let matches:any;try{matches=JSON.parse(r.stdout.trim()||"[]");}catch(e){throw new Error("ast-grep returned invalid JSON: "+e);}
  if(!Array.isArray(matches))throw new Error("ast-grep returned a non-list JSON payload");
  const declarations:{path:string;name:string;line:number}[]=[];
  for(const m of matches){
    if(!isObject(m))continue;
    const name=String(m.text||"").match(/\bdata\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/);if(!name)throw new Error("ast-grep matched a data class but class name could not be read");
    const path=realPath(String(m.file||""));declarations.push({path:inside(path,root)?relative(root,path):String(m.file||""),name:name[1],line:Number(m.range?.start?.line||0)+1});
  }
  declarations.sort((a,b)=>(a.path<b.path?-1:a.path>b.path?1:0)||a.line-b.line||(a.name<b.name?-1:a.name>b.name?1:0));
  const occurrences=new Map<string,number>();
  return declarations.map(d=>{const k=d.path+":"+d.name,n=(occurrences.get(k)||0)+1;occurrences.set(k,n);return {symbol:k+"#"+n,line:d.line};});
}
const readBudget=(p:string)=>existsSync(p)?JSON.parse(readText(p)):{};
function budgetCount(data:Record<string,unknown>){
  const value=BUDGET_KEY in data?data[BUDGET_KEY]:-1;
  if(typeof value==="boolean")return Number(value);
  if(typeof value==="number"&&Number.isFinite(value))return Math.trunc(value);
  if(typeof value==="string"&&/^[+-]?[0-9]+$/.test(value.trim()))return Number(value);
  throw new Error("invalid integer data-class budget: "+String(value));
}
export function trackedSymbols(budget:Record<string,any>):Set<string>|null{
  const t=budget[TRACKED_KEY];if(t==null)return null;if(!Array.isArray(t)||!t.every(v=>typeof v==="string"))throw new Error(TRACKED_KEY+" must be a list of strings");return new Set(t);
}
export async function main(args=process.argv.slice(2)){
  const root=positionals(args,["--budget","--rule"])[0];if(!root){console.error("source root is required");return 2;}
  const budgetPath=realPath(option(args,"--budget",ROOT+"/data-class-budget.json")!),rule=realPath(option(args,"--rule",import.meta.dir+"/public-abi-data-class.yaml")!);
  let declarations:DataClassDeclaration[];try{declarations=await collectPublicDataClasses(root,rule);}catch(e){console.log("data-class budget gate: "+(e as Error).message);return 2;}
  const count=declarations.length,current=new Set(declarations.map(d=>d.symbol));
  if(args.includes("--update")){
    const prev=budgetCount(readBudget(budgetPath));if(prev>=0&&count>prev){console.log(`refusing to RAISE the data-class budget (${prev} -> ${count}); the ratchet only moves down. Demote a public data class to @Poko instead.`);return 1;}
    writeFileSync(budgetPath,JSON.stringify({[BUDGET_KEY]:count,[TRACKED_KEY]:[...current].sort()},null,2)+"\n");console.log(`data-class budget set to ${count}; tracked ${current.size} declarations`);return 0;
  }
  const data=readBudget(budgetPath),budget=budgetCount(data),check=args.includes("--check");
  if(budget<0){console.log(`data-class budget gate: missing ${budgetPath} (run with --update once to seed)`);return 1;}
  let tracked:Set<string>|null;try{tracked=trackedSymbols(data);}catch(e){console.log("data-class budget gate: invalid data-class-budget.json: "+(e as Error).message);return 1;}
  const seed="bun .claude/hooks/rules/detect-public-data-class-budget.ts src/commonMain/kotlin --update";
  if(!tracked){console.log(`data-class budget gate: missing ${TRACKED_KEY} in data-class-budget.json (run \`${seed}\` to seed the tracked declaration set)`);return 1;}
  if(check&&count>budget){console.log(`PUBLIC DATA-CLASS BUDGET EXCEEDED: ${count} public \`data class\` in commonMain, budget is ${budget}.\n  You added a public \`data class\`. Public data classes break binary compatibility when a\n  field is added later (constructor + copy() signatures change). Project policy: use\n  \`@Poko class\` for growable read-only result/response/metadata types (value semantics\n  without copy()/componentN()), or a builder for construct-types. Keep \`data class\` ONLY\n  for genuinely-frozen small value types — and if so, demote a different one so the budget\n  does not rise. See CLAUDE.md ("Public value types").`);return 1;}
  const fresh=[...current].filter(s=>!tracked!.has(s)).sort(),missing=[...tracked].filter(s=>!current.has(s)).sort();
  if(check&&fresh.length){console.log("NEW PUBLIC DATA-CLASS DECLARATION(S) REQUIRE ACKNOWLEDGMENT:\n"+fresh.map(s=>"  - "+s).join("\n")+ `\nRun \`${seed}\` in the same commit if this public data class is intentional. The count ratchet still refuses upward movement.`);return 1;}
  if(check&&missing.length){console.log("TRACKED PUBLIC DATA-CLASS DECLARATION(S) NO LONGER DETECTED:\n"+missing.map(s=>"  - "+s).join("\n")+"\n\nThis can indicate:\n  1. A rule regression (the ast-grep rule stopped matching these declarations)\n  2. An ast-grep version change with grammar differences\n  3. The declarations were intentionally removed (if so, run --update to re-seed)\n\nIf these classes still exist and should be tracked, investigate the ast-grep rule.\nIf they were intentionally removed, run:\n  "+seed);return 1;}
  console.log(`data-class budget gate OK: ${count} public data class (budget ${budget}, tracked ${tracked.size} declarations)`);return 0;
}
if(import.meta.main)process.exitCode=await main();
