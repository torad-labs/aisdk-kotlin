#!/usr/bin/env bun
import {existsSync,copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename} from "node:path";
import {ROOT,files,stem,readText,execute,astGrepBinary,resolveEventPath} from "../lib/runtime.ts";
export async function scan(binary:string,rule:string,target:string):Promise<[number,Record<string,any>[],string]>{
  const r=await execute([binary,"scan","--rule",rule,target,"--json=compact"],{timeout:10000});
  const payload=JSON.parse(r.stdout.trim()||"[]");return [r.returncode,Array.isArray(payload)?payload.filter(x=>x&&typeof x==="object"&&!Array.isArray(x)):[],r.stderr];
}
const applyFix=(binary:string,rule:string,target:string)=>execute([binary,"scan","--rule",rule,target,"--update-all"],{timeout:10000});
export async function validateRuleFile(binary:string,rule:string,dir:string){
  const errors:string[]=[],text=readText(rule),ids=new Set([...text.matchAll(/^id:\s*["']?([A-Za-z0-9_.:-]+)/gm)].map(m=>m[1])),name=basename(rule);
  if(!ids.size)return [name+": no rule ids found"];
  const bad=dir+"/fixtures/"+stem(rule)+"/bad.kt",good=dir+"/fixtures/"+stem(rule)+"/good.kt";
  if(!existsSync(bad)||!existsSync(good))return [`${name}: missing fixtures/${stem(rule)}/bad.kt or good.kt`];
  const [rc,matches,err]=await scan(binary,rule,bad);if(![0,1].includes(rc))return [name+": bad fixture scan failed: "+(err.trim()||rc)];
  const matched=new Set(matches.map(m=>m.ruleId||m.rule_id||m.id)),missing=[...ids].filter(id=>!matched.has(id)).sort();
  if(missing.length)errors.push(name+": bad.kt did not match "+missing.join(", "));
  const [rg,gm,eg]=await scan(binary,rule,good);
  if(![0,1].includes(rg))errors.push(name+": good fixture scan failed: "+(eg.trim()||rg));else if(gm.length)errors.push(`${name}: good.kt matched ${gm.length} time(s)`);
  if(/^\s*fix\s*:/m.test(text)){
    const tmp=mkdtempSync(tmpdir()+"/aisdk-migration-");try{
      const scratch=tmp+"/bad.kt";copyFileSync(bad,scratch);
      const first=await applyFix(binary,rule,scratch);if(![0,1].includes(first.returncode))errors.push(name+": fix application failed: "+(first.stderr.trim()||first.returncode));
      const [,after]=await scan(binary,rule,scratch);if(after.length)errors.push(`${name}: fixed bad.kt still matches ${after.length} time(s)`);
      const once=readText(scratch),second=await applyFix(binary,rule,scratch);
      if(![0,1].includes(second.returncode))errors.push(name+": second fix application failed: "+(second.stderr.trim()||second.returncode));
      if(once!==readText(scratch))errors.push(name+": fix is not idempotent");
    }finally{rmSync(tmp,{recursive:true,force:true});}
  }return errors;
}
export async function main(args=process.argv.slice(2)){
  const dir=resolveEventPath(args[0]||"docs/migrations",ROOT),binary=astGrepBinary(true);if(!binary){console.log("ERROR: ast-grep not found");return 2;}
  const rules=files(dir).filter(p=>p.endsWith(".yaml"));if(!rules.length){console.log("ERROR: no migration rule files in "+dir);return 2;}
  const errors:string[]=[];for(const rule of rules)errors.push(...await validateRuleFile(binary,rule,dir));
  if(errors.length){console.log(`MIGRATION RULE FAIL: ${errors.length} issue(s)`);for(const e of errors)console.log("  - "+e);return 1;}
  console.log(`migration rule gate OK: ${rules.length} rule file(s)`);return 0;
}
if(import.meta.main)process.exitCode=await main();
