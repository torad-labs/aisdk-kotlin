#!/usr/bin/env bun
/** Install gate: parse, semantic, hunk, autofix-registry, apply and scaffold modes. */
import {existsSync,statSync} from "node:fs";
import {dirname,basename,relative} from "node:path";
import {realPath} from "../lib/path.ts";
import {ROOT,readText,files,stem,isObject,tempFile,cleanup,execute,astGrepBinary,option} from "../lib/runtime.ts";
export {astGrepBinary};
const PROBE="package probe\n\npublic class Probe {\n    public fun run(): Int = 0\n}\n";
const STUB_BAD="TODO: replace with code that MUST match this rule",STUB_GOOD="TODO: replace with code that MUST NOT match this rule";
const STUB_TEMPLATE="TODO: replace with an ast-grep fix template",STUB_INPUT="TODO: replace with code BEFORE applying this fix",STUB_OUTPUT="TODO: replace with code AFTER applying this fix";
const FIX=/^\s*fix\s*:/m,RELATIONAL=/^\s*-?\s*(inside|precedes|follows):/m;
const rulesRoot=ROOT+"/.rules/kotlin/ast-grep",legacy=import.meta.dir+"/kotlin";
export const lanes=[rulesRoot+"/rules",rulesRoot+"/rules-style",legacy];
const ruleFiles=(dir:string)=>files(dir).filter(p=>p.endsWith(".yaml"));
export const parses=(stderr:string,rc:number)=>[0,1].includes(rc)&&!["Cannot parse","not a valid ast-grep rule","Rule must specify","is not a valid"].some(s=>stderr.includes(s));
export const ktFixtureText=(text:string)=>text.trimStart().startsWith("package")?text:"package probe\n\n"+text;
export const writeKt=(text:string)=>tempFile(ktFixtureText(text),".kt");
export async function scan(binary:string,rule:string,code:string,timeout=10000):Promise<[number,number,string]>{
  const r=await execute([binary,"scan","--rule",rule,code,"--json=compact"],{timeout});
  let n=0;try{const v=JSON.parse(r.stdout.trim()||"[]");if(Array.isArray(v))n=v.length;}catch{}
  return [r.returncode,n,r.stderr];
}
export const ruleYamlMatches=(a:string,b:string)=>JSON.stringify(a.trim().split("\n").map(l=>l.trimEnd()))===JSON.stringify(b.trim().split("\n").map(l=>l.trimEnd()));
function readManifest(p:string):Record<string,any>[]|null{
  try{const r=JSON.parse(readText(p));if(!Array.isArray(r)||!r.length){console.log("ERROR: manifest must be a non-empty JSON list");return null;}if(!r.every(isObject)){console.log("ERROR: manifest entries must be JSON objects");return null;}return r;}
  catch(e){console.log("ERROR: cannot read manifest: "+e);return null;}
}
export function missingManifestEntries(rules:Record<string,any>[]){
  const dir=existsSync(lanes[0])?lanes[0]:existsSync(legacy)?legacy:null;
  if(!dir)throw new Error("canonical rules dir not found: "+lanes[0]);
  const ids=new Set(rules.map(r=>String(r.id)));return ruleFiles(dir).map(stem).filter(id=>!ids.has(id)).sort();
}
export function resolveRulePath(id:string){return lanes.map(d=>d+"/"+id+".yaml").find(p=>existsSync(p)&&statSync(p).isFile())||null;}
export function manifestYamlDrift(manifest:string,rules:Record<string,any>[]):[string,string][]{
  if(realPath(manifest)!==realPath(ROOT+"/.claude/hooks/rules/manifest.json"))return [];
  const drift:[string,string][]=[];for(const r of rules){if(typeof r.yaml!=="string")continue;const p=resolveRulePath(String(r.id??"?"));if(p&&!ruleYamlMatches(readText(p),r.yaml))drift.push([String(r.id??"?"),"manifest yaml differs from "+relative(ROOT,p)]);}return drift;
}
export function readRegistry(p:string):[string[]|null,string|null]{
  let payload:any;try{payload=JSON.parse(readText(p));}catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT"?[[],null]:[null,"cannot read autofix registry: "+e];}
  const entries=isObject(payload)&&"autofix" in payload?payload.autofix:Array.isArray(payload)?payload:null;
  if(entries===null)return [null,"autofix registry must be a JSON list or {autofix: [...]}"];
  if(!Array.isArray(entries))return [null,"autofix 'autofix' field must be a list"];
  const ids:string[]=[];
  for(const [i,e] of entries.entries()){
    const id=typeof e==="string"?e:isObject(e)&&typeof e.id==="string"?e.id:null;
    if(id===null)return [null,`entry ${i+1} must be a rule id string or object with string id`];
    if(!id.trim())return [null,`entry ${i+1} has empty rule id`];ids.push(id);
  }
  const duplicates=[...new Set(ids.filter((id,i)=>ids.indexOf(id)!==i))].sort();
  return duplicates.length?[null,"duplicate autofix rule id(s): "+duplicates.join(", ")]:[ids,null];
}
const needsExamples=(a:unknown,b:unknown)=>typeof a!=="string"||typeof b!=="string"||["",STUB_BAD].includes(a.trim())||["",STUB_GOOD].includes(b.trim());
const needsFixExamples=(a:string,b:string)=>["",STUB_INPUT].includes(a.trim())||["",STUB_OUTPUT].includes(b.trim());
export async function parseMode(binary:string,dir:string){
  const rules=ruleFiles(dir);if(!rules.length){console.log("ERROR: no rule files in "+dir);return 2;}
  const probe=tempFile(PROBE,".kt"),bad:[string,string][]=[];
  try{for(const rule of rules){const [rc,,err]=await scan(binary,rule,probe);if(!parses(err,rc))bad.push([basename(rule),err.split("\n").find(l=>l.trim())?.trim()||"exit "+rc]);}}finally{cleanup(probe);}
  if(bad.length){console.log(`INVALID: ${bad.length}/${rules.length} rule files failed to parse`);for(const [n,e] of bad)console.log("  - "+n+": "+e);return 1;}
  console.log(`ok: all ${rules.length} rule files parse`);return 0;
}
function printFailures(label:string,failures:[string,string][],total?:number,passed?:number){
  console.log(`${label}: ${failures.length}${total===undefined?"":"/"+total} ${total===undefined?"issue(s)":"rules rejected"}`);
  for(const [id,why] of failures)console.log("  - "+id+": "+why);
  if(passed!==undefined)console.log("("+passed+" passed)");
}
export async function semanticMode(binary:string,manifest:string,registry?:string){
  const rules=readManifest(manifest);if(!rules)return 2;
  let missing:string[];try{missing=missingManifestEntries(rules);}catch(e){console.log("SEMANTIC FAIL: "+(e as Error).message);return 1;}
  if(missing.length){console.log(`SEMANTIC FAIL: ${missing.length} rule files have no manifest entry`);for(const id of missing)console.log("  - "+id+": missing manifest entry");return 1;}
  const drift=manifestYamlDrift(manifest,rules);if(drift.length){printFailures("SEMANTIC FAIL",drift);console.log("Copy the .yaml file into the manifest entry; the file is the source of truth for what ci-gate enforces.");return 1;}
  const failures:[string,string][]=[];let passed=0;
  for(const r of rules){
    const id=String(r.id??"?");if(needsExamples(r.badExample,r.goodExample)){failures.push([id,"needs examples"]);continue;}
    const rule=tempFile(r.yaml||"",".yaml"),bad=writeKt(r.badExample),good=writeKt(r.goodExample);
    try{
      const [rc,n,err]=await scan(binary,rule,bad);if(!parses(err,rc)){failures.push([id,"rule does not parse"]);continue;}
      const [,ng]=await scan(binary,rule,good);
      if(n<1)failures.push([id,"badExample NOT matched (rule too weak / wrong)"]);else if(ng>0)failures.push([id,`goodExample WRONGLY matched x${ng} (false positive)`]);else passed++;
    }finally{cleanup(rule,bad,good);}
  }
  if(failures.length){printFailures("SEMANTIC FAIL",failures,rules.length,passed);return 1;}
  const issues=await validateAutofixRegistry(binary,rules,registry||dirname(realPath(manifest))+"/autofix-registry.json");
  if(issues.length){printFailures("SEMANTIC FAIL",issues);return 1;}
  console.log(`ok: all ${rules.length} rules match bad + skip good`);return 0;
}
export async function hunkMode(binary:string,manifest:string){
  const rules=readManifest(manifest);if(!rules)return 2;
  const failures:[string,string][]=[];let passed=0;
  for(const r of rules){
    const id=String(r.id??"?"),expectation=String(r.hunkExpectation||"same"),members=r.memberExamples??[];
    const fail=(why:string)=>failures.push([id,why]);
    if(!["same","no-match"].includes(expectation)){fail("invalid hunkExpectation "+JSON.stringify(expectation));continue;}
    if("hunkUnsafe" in r&&typeof r.hunkUnsafe!=="boolean"){fail("hunkUnsafe must be a boolean");continue;}
    if("memberExample" in r){fail("memberExample is deprecated; use memberExamples");continue;}
    if(!Array.isArray(members)||!members.every(x=>typeof x==="string")){fail("memberExamples must be a list of strings");continue;}
    if(RELATIONAL.test(r.yaml||"")&&!("hunkExpectation" in r)&&r.hunkUnsafe!==true&&!members.length){fail("relational rule must declare hunk handling (hunkExpectation, hunkUnsafe=true, or memberExamples)");continue;}
    if(needsExamples(r.badExample,r.goodExample)){fail("needs examples");continue;}
    const badText=r.badHunkExample??r.badExample,goodText=r.goodHunkExample??r.goodExample;
    if(typeof badText!=="string"||typeof goodText!=="string"){fail("hunk examples must be strings");continue;}
    const rule=tempFile(r.yaml||"",".yaml"),bad=tempFile(badText,".kt"),good=tempFile(goodText,".kt");
    try{
      const [rc,n,err]=await scan(binary,rule,bad);if(!parses(err,rc)){fail("rule does not parse in bad hunk scan");continue;}
      const [rg,ng,eg]=await scan(binary,rule,good);if(!parses(eg,rg)){fail("rule does not parse in good hunk scan");continue;}
      if(expectation==="same"){if(n<1)fail("badExample hunk NOT matched (context-fragile rule)");else if(ng>0)fail(`goodExample hunk WRONGLY matched x${ng}`);}
      else if(n>0||ng>0)fail(`hunkExpectation=no-match but hunk matched bad=${n} good=${ng}`);
      for(const [i,text] of members.entries()){
        const p=tempFile(text,".kt");let rc:number,nm:number,err:string;
        try{[rc,nm,err]=await scan(binary,rule,p);}finally{cleanup(p);}
        if(!parses(err,rc)){fail(`memberExample[${i+1}] does not parse in hunk scan`);break;}
        if(nm>0){fail(`memberExample[${i+1}] WRONGLY matched x${nm}`);break;}
      }
      if(!failures.some(([existing])=>existing===id))passed++;
    }finally{cleanup(rule,bad,good);}
  }
  if(failures.length){printFailures("HUNK FAIL",failures,rules.length,passed);return 1;}
  console.log(`ok: all ${rules.length} rules satisfy hunk-mode expectations`);return 0;
}
const applyFix=(binary:string,rule:string,path:string)=>execute([binary,"scan","--rule",rule,"--update-all",path],{timeout:10000});
export async function checkFixExample(binary:string,rule:string,before:string,after:string){
  const p=writeKt(before);try{
    if(![0,1].includes((await applyFix(binary,rule,p)).returncode))return "fix command failed";
    const fixed=readText(p);if(fixed!==ktFixtureText(after))return "output did not match expected fixed code";
    if(![0,1].includes((await applyFix(binary,rule,p)).returncode))return "second fix command failed";
    if(readText(p)!==fixed)return "fix is not idempotent";
    const [rc,count,err]=await scan(binary,rule,p);if(!parses(err,rc))return "fixed output did not parse for clean re-scan";
    return count?`fixed output still matches x${count}`:null;
  }finally{cleanup(p);}
}
export async function validateAutofixRegistry(binary:string,rules:Record<string,any>[],registry:string):Promise<[string,string][]>{
  const [ids,error]=readRegistry(registry);if(error)return [["<registry>",error]];const failures:[string,string][]=[];
  const byId=new Map(rules.map(r=>[String(r.id),r]));
  for(const id of ids||[]){
    const r=byId.get(id),fail=(s:string)=>failures.push([id,s]);
    if(!r){fail("registered rule has no manifest entry");continue;}
    if(typeof r.yaml!=="string"||!FIX.test(r.yaml)){fail("registered rule must include ast-grep fix:");continue;}
    if(!Array.isArray(r.fixExamples)||!r.fixExamples.length){fail("registered rule must declare non-empty fixExamples");continue;}
    const p=tempFile(r.yaml,".yaml");try{for(const [i,e] of r.fixExamples.entries()){
      const prefix=`fixExamples[${i+1}] `;
      if(!isObject(e)){fail(prefix+"must be an object");continue;}
      if(typeof e.input!=="string"||typeof e.output!=="string"){fail(prefix+"needs string input and output");continue;}
      if(needsFixExamples(e.input,e.output)){fail(prefix+"needs examples");continue;}
      const reason=await checkFixExample(binary,p,e.input,e.output);if(reason)fail(prefix+reason);
    }}finally{cleanup(p);}
  }return failures;
}
async function countTreeHits(binary:string,rule:string,targets:string[]){
  const r=await execute([binary,"scan","--rule",rule,...targets,"--json=compact"],{timeout:30000});
  try{const v=JSON.parse(r.stdout.trim()||"[]");return Array.isArray(v)?v.length:0;}catch{return 0;}
}
export async function applyAutofixMode(binary:string,registry:string,targets:string[]){
  const [ids,error]=readRegistry(registry);if(error){console.log("AUTOFIX FAIL: "+error);return 2;}
  if(!ids?.length){console.log("autofix registry OK: no registered rules");return 0;}
  if(!targets.length){console.log("ERROR: --apply-autofix requires at least one target path");return 2;}
  const parent=dirname(realPath(registry)),dirs=[parent+"/rules",parent+"/rules-style",parent+"/kotlin"],applied:[string,number][]=[],failures:[string,string][]=[];
  for(const id of ids){
    const rule=dirs.map(d=>d+"/"+id+".yaml").find(existsSync);if(!rule){failures.push([id,"rule file not found in "+JSON.stringify(dirs)]);continue;}
    const before=await countTreeHits(binary,rule,targets);if(before<1)continue;
    const r=await execute([binary,"scan","--rule",rule,"--update-all",...targets],{timeout:30000});
    if(![0,1].includes(r.returncode)){failures.push([id,"fix command failed"]);continue;}
    const after=await countTreeHits(binary,rule,targets);if(after)failures.push([id,`fix left ${after} matching site(s)`]);else applied.push([id,before]);
  }
  if(failures.length){printFailures("AUTOFIX FAIL",failures);return 1;}
  if(applied.length){console.log("AUTOFIX APPLIED — review and restage the changed files before committing:");for(const [id,n] of applied)console.log(`  - ${id}: fixed ${n} site(s)`);return 1;}
  console.log("autofix registry OK: no fixes needed");return 0;
}
export function newEntryMode(id:string,includeFix=false){
  const path=resolveRulePath(id);if(!path){console.error(`ERROR: rule '${id}' not found in the LAW or style lane`);return 2;}
  let yaml:string;try{yaml=readText(path);}catch(e){console.error("ERROR: cannot read rule file "+path+": "+e);return 2;}
  const severity=yaml.split("\n").map(l=>l.trim()).find(l=>l.startsWith("severity:"))?.slice(9).trim().replace(/^["']+|["']+$/g,"")||"warning";
  if(includeFix&&!FIX.test(yaml))yaml+=(yaml.endsWith("\n")?"":"\n")+"fix: |-\n  "+STUB_TEMPLATE+"\n";
  const entry:Record<string,any>={id,severity,yaml,badExample:STUB_BAD,goodExample:STUB_GOOD};
  if(includeFix)entry.fixExamples=[{input:STUB_INPUT,output:STUB_OUTPUT}];
  console.log(JSON.stringify(entry,null,2));return 0;
}
export async function main(args=process.argv.slice(2)){
  if(args[0]==="--new"){if(!args[1]){console.log("ERROR: --new requires a rule id");return 2;}return newEntryMode(args[1],args.slice(2).includes("--fix"));}
  const binary=astGrepBinary();if(!binary){console.log("ERROR: ast-grep not found on PATH");return 2;}
  if(["--manifest","--hunk-mode","--apply-autofix"].includes(args[0])){
    if(!args[1]){console.log("ERROR: "+args[0]+" requires a "+(args[0]==="--apply-autofix"?"registry path":"path"));return 2;}
    if(args[0]==="--manifest"){
      if(args.includes("--autofix-registry")&&!option(args,"--autofix-registry")){console.log("ERROR: --autofix-registry requires a path");return 2;}
      return semanticMode(binary,args[1],option(args,"--autofix-registry"));
    }
    return args[0]==="--hunk-mode"?hunkMode(binary,args[1]):applyAutofixMode(binary,args[1],args.slice(2));
  }
  const dir=args[0]||(existsSync(lanes[0])?lanes[0]:existsSync(legacy)?legacy:lanes[0]);
  if(!existsSync(dir)||!statSync(dir).isDirectory()){console.log("ERROR: rules dir not found: "+dir);return 2;}
  return parseMode(binary,dir);
}
if(import.meta.main)process.exitCode=await main();
