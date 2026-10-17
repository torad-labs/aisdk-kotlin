#!/usr/bin/env bun
import {existsSync,writeFileSync} from "node:fs";
import {basename} from "node:path";
import {ROOT,files,stem,readText,execute,astGrepBinary} from "../lib/runtime.ts";
export class RuleDidNotRun extends Error {}
export async function count(binary:string,rule:string,dirs:string[]){
  const r=await execute([binary,"scan","--rule",rule,...dirs],{cwd:ROOT});
  if(![0,1].includes(r.returncode))throw new RuleDidNotRun(`${basename(rule)}: ast-grep exited ${r.returncode}: ${r.stderr.trim().slice(0,400)}`);
  return r.stdout.split("\n").filter(l=>l.startsWith("warning[")||l.startsWith("error[")).length;
}
export async function main(args=process.argv.slice(2),options:{styleDir?:string;budgetFile?:string}={}){
  const dirs=(args[0]||"").split(/\s+/u).filter(Boolean);if(!dirs.length)dirs.push("src/commonMain/kotlin");
  const binary=astGrepBinary(true);if(!binary){console.error("check-style-rule-counts: ast-grep not found");return 1;}
  const rules=files(options.styleDir??ROOT+"/.rules/kotlin/ast-grep/rules-style").filter(p=>p.endsWith(".yaml")&&!stem(p).startsWith("disabled_")),current:Record<string,number>=Object.create(null);
  try{for(const r of rules)current[stem(r)]=await count(binary,r,dirs);}catch(e){if(!(e instanceof RuleDidNotRun))throw e;console.log("style-rule count gate FAILED — a rule did not run (a broken rule is not a clean rule):\n  "+e.message);return 1;}
  const path=options.budgetFile??import.meta.dir+"/style-rule-count-budget.json";
  const save=(v:Record<string,number>)=>writeFileSync(path,JSON.stringify({schemaVersion:1,maxViolationsByRule:v},null,2)+"\n");
  if(args.includes("--update")){save(current);console.log(`style-rule count budget re-seeded for ${rules.length} rule(s) — review the diff`);return 0;}
  const budget=existsSync(path)?JSON.parse(readText(path)).maxViolationsByRule||{}:{};
  const names=Object.keys(current),hasBudget=(name:string)=>Object.hasOwn(budget,name);
  for(const name of names)if(hasBudget(name)&&!((typeof budget[name]==="number"&&Number.isFinite(budget[name]))||typeof budget[name]==="boolean"))throw new Error("invalid numeric style-rule budget for "+name);
  const regressions=names.filter(n=>hasBudget(n)&&current[n]>budget[n]),unbudgeted=names.filter(n=>!hasBudget(n)),slack=names.filter(n=>hasBudget(n)&&current[n]<budget[n]);
  console.log(`style rule scan: ${rules.length} rules, ${Object.values(current).reduce((a,b)=>a+b,0)} live violation(s)`);
  for(const n of names.sort((a,b)=>current[b]-current[a]))if(current[n])console.log(`  ${n}: ${current[n]}`);
  if(regressions.length){console.log("\nstyle-rule count gate FAILED — these rose:");for(const n of regressions)console.log(`  ${n}: ${budget[n]} -> ${current[n]}`);return 1;}
  if(unbudgeted.length){console.log("\nstyle-rule count gate FAILED — no budget entry (a rule must not join this lane invisibly):");for(const n of unbudgeted)console.log("  "+n);return 1;}
  if(slack.length){for(const n of slack){console.log(`  ratchet tightened: ${n}: ${budget[n]} -> ${current[n]}`);budget[n]=current[n];}save(budget);console.log(`style-rule count gate OK: ${slack.length} rule(s) tightened, none regressed`);return 0;}
  console.log("style-rule count gate OK: no rule regressed");return 0;
}
if(import.meta.main)process.exitCode=await main();
