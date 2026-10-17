#!/usr/bin/env bun
/** The fixtures remain Python LANGUAGE text, never Python executable programs.
 * --stdin explicitly selects the parser from each rule's language: python,
 * regardless of the preserved fixture's .txt extension.
 */
import {existsSync} from "node:fs";
import {basename} from "node:path";
import {ROOT,files,stem,readText,inside,execute,astGrepBinary,resolveEventPath} from "../lib/runtime.ts";
export async function scan(binary:string,rule:string,targets:string[]):Promise<[number,number,string]>{
  if(!targets.length)return [0,0,""];
  const r=await execute([binary,"scan","--rule",rule,...targets,"--json=compact"],{timeout:10000});
  const v=JSON.parse(r.stdout.trim()||"[]");return [r.returncode,Array.isArray(v)?v.length:0,r.stderr];
}
async function scanFixture(binary:string,rule:string,path:string):Promise<[number,number,string]>{
  const r=await execute([binary,"scan","--rule",rule,"--stdin","--json=compact"],{input:readText(path),timeout:10000});
  const v=JSON.parse(r.stdout.trim()||"[]");return [r.returncode,Array.isArray(v)?v.length:0,r.stderr];
}
export async function validateRule(binary:string,rule:string,fixtures:string){
  const name=basename(rule),bad=fixtures+"/"+stem(rule)+"/bad.txt",good=fixtures+"/"+stem(rule)+"/good.txt";
  if(!existsSync(bad)||!existsSync(good))return [`${name}: missing fixtures/${stem(rule)}/bad.txt or good.txt`];
  const errors:string[]=[],[rc,n,err]=await scanFixture(binary,rule,bad);
  if(![0,1].includes(rc))return [name+": bad fixture scan failed: "+(err.trim()||rc)];
  if(n<1)errors.push(name+": bad.txt did not match");
  const [rg,ng,eg]=await scanFixture(binary,rule,good);if(![0,1].includes(rg))errors.push(name+": good fixture scan failed: "+(eg.trim()||rg));else if(ng)errors.push(`${name}: good.txt matched ${ng} time(s)`);
  return errors;
}
export async function main(args=process.argv.slice(2)){
  const dir=resolveEventPath(args[0]||".claude/hooks/rules/python",ROOT),source=resolveEventPath(args[1]||".claude/hooks",ROOT),binary=astGrepBinary(true);
  if(!binary){console.log("ERROR: ast-grep not found");return 2;}
  const rules=files(dir).filter(p=>p.endsWith(".yaml"));if(!rules.length){console.log("ERROR: no Python guard rule files in "+dir);return 2;}
  const errors:string[]=[];for(const rule of rules)errors.push(...await validateRule(binary,rule,dir+"/fixtures"));
  if(errors.length){console.log(`PYTHON GUARD RULE FAIL: ${errors.length} issue(s)`);for(const e of errors)console.log("  - "+e);return 1;}
  const sources=files(source,true).filter(p=>p.endsWith(".py")&&!p.split("/").includes("__pycache__")&&!inside(p,dir+"/fixtures"));
  console.log(`python guard fixture gate OK: ${rules.length} rule file(s)`);console.log("python guard warning report:");
  for(const rule of rules){const [rc,n,err]=await scan(binary,rule,sources);if(![0,1].includes(rc)){console.log(`  ${stem(rule)}: scan error: ${err.trim()||rc}`);return 1;}console.log(`  ${stem(rule)}: ${n} warning(s)`);}
  return 0;
}
if(import.meta.main)process.exitCode=await main();
