#!/usr/bin/env bun
/** Preserve the release promotion, credential isolation and step-scoped build rules. */
import {dirname} from "node:path";
import {realPath} from "../lib/path.ts";
import {readText,positionals} from "../lib/runtime.ts";
export type Job={name:string;block:string};
const required=["fetch-depth: 0",'case "${RELEASE_LINE}" in',"SNAPSHOT",'git merge-base --is-ancestor "${GITHUB_SHA}" origin/main'];
const secrets=["secrets.SIGNING_","secrets.SONATYPE_"];
const thirdParty:[RegExp,string][]=[
  [/\bnpm\s+(?:ci|install|i)\b/,"npm install"],[/\bpnpm\s+(?:install|i)\b/,"pnpm install"],[/\byarn\s+install\b/,"yarn install"],[/\bpip\s+install\b/,"pip install"],[/\bgit\s+clone\b/,"git clone"],[/\.\/gradlew\s+check\b/,"./gradlew check"],[/\bnode\s+tools\//,"node tools/"]
];
const secondBuild:[RegExp,string][]=[
  [/tools\/run-local-staging-smoke/,"tools/run-local-staging-smoke (second, unverified Gradle build)"],
  [/\.\/gradlew\s[^\n]*(?:\s-p\s|--project-dir\b)/,"./gradlew -p/--project-dir (second build root)"],
  [/\.\/gradlew\s[^\n]*(?:\s-b\s|--build-file\b)/,"./gradlew -b/--build-file (second build script)"]
];
export const stripYamlComments=(s:string)=>s.replace(/^\s*#.*$/gm,"");
export function parseJobs(text:string):Map<string,Job>{
  const jobs=new Map<string,Job>(),start=/^jobs:\s*$/m.exec(text);if(!start)return jobs;
  const tail=text.slice(start.index+start[0].length),matches=[...tail.matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)];
  for(const [i,m] of matches.entries())jobs.set(m[1],{name:m[1],block:tail.slice(m.index!+m[0].length,matches[i+1]?.index??tail.length)});
  return jobs;
}
export function extractNeeds(block:string):Set<string>{
  const scalar=block.match(/^    needs:\s*([A-Za-z0-9_-]+)\s*$/m);if(scalar)return new Set([scalar[1]]);
  const inline=block.match(/^    needs:\s*\[([^\]]+)]\s*$/m);if(inline)return new Set(inline[1].split(",").map(s=>s.trim()).filter(Boolean));
  const list=block.match(/^    needs:\s*\n((?:      - .+\n)+)/m);return new Set(list?list[1].split("\n").map(l=>l.trim()).filter(l=>l.startsWith("- ")).map(l=>l.slice(2).trim()):[]);
}
const hasPackagesWrite=(s:string)=>/^      packages:\s*write\s*$/m.test(s);
const runsRepoCode=(s:string)=>["run: ./gradlew","run: node tools/","bash .claude/hooks/rules/ci-gate.sh","run: |\n          ./gradlew"].some(n=>s.includes(n));
export function jobHoldsPublishCredentials(s:string){return /^      (?:id-token|attestations|packages):\s*write\s*$/m.test(s)||secrets.some(n=>s.includes(n));}
export function jobSteps(s:string){const starts=[...s.matchAll(/^      - /gm)].map(m=>m.index!);return starts.map((start,i)=>s.slice(start,starts[i+1]??s.length));}
export function jobLevelEnv(s:string){return s.match(/^    env:\s*\n((?:^      .*\n|^\s*\n)*)/m)?.[1]||"";}
export function credentialedStepSecondBuildHits(s:string){
  const inherited=secrets.some(n=>jobLevelEnv(s).includes(n));
  return jobSteps(s).filter(step=>inherited||secrets.some(n=>step.includes(n))).flatMap(step=>secondBuild.filter(([p])=>p.test(step)).map(([,label])=>label));
}
export function transitiveNeeds(jobs:Map<string,Job>,start:string){
  const seen=new Set<string>(),frontier=[start];
  while(frontier.length){const current=frontier.pop()!;for(const dep of extractNeeds(jobs.get(current)?.block||""))if(!seen.has(dep)){seen.add(dep);frontier.push(dep);}}
  return seen;
}
function npmrcDisablesScripts(path:string){try{return /^\s*ignore-scripts\s*=\s*true\s*$/m.test(readText(dirname(dirname(dirname(realPath(path))))+"/.npmrc"));}catch{return false;}}
export function validate(path:string){
  const text=readText(path),issues:string[]=[],top=text.match(/^permissions:\n((?:^  .+\n)+)/m)?.[1]||"";
  if(!top.includes("contents: read"))issues.push("top-level permissions must include contents: read");
  if(top.includes("packages: write"))issues.push("top-level permissions must not grant packages: write");
  const jobs=parseJobs(text),preflight=jobs.get("preflight");
  if(!preflight)issues.push("release workflow must define a preflight job");
  else {
    const code=stripYamlComments(preflight.block);
    for(const guard of required)if(!code.includes(guard))issues.push("preflight job is missing required guard: "+guard);
    if(hasPackagesWrite(preflight.block))issues.push("preflight job must not have packages: write");
  }
  for(const job of jobs.values()){
    const needs=extractNeeds(job.block);
    if(job.name!=="preflight"&&runsRepoCode(job.block)&&!needs.has("preflight"))issues.push(`job ${job.name} runs repo code before depending on preflight`);
    if(job.name!=="publish"&&hasPackagesWrite(job.block))issues.push(`job ${job.name} must not have packages: write`);
    const stepHits=credentialedStepSecondBuildHits(job.block);
    if(stepHits.length)issues.push(`job ${job.name} exports publish credentials into a step that also launches a second Gradle build (${[...new Set(stepHits)].sort().join(", ")}); split the step so the secrets' env ends before the second build starts`);
    if(jobHoldsPublishCredentials(job.block)){
      const hits=thirdParty.filter(([p])=>p.test(job.block)).map(([,label])=>label);
      if(hits.length)issues.push(`job ${job.name} executes third-party code (${hits.join(", ")}) while holding publish credentials; move verification into a contents: read job consumed via needs:`);
      if([...job.block.matchAll(/\bnpm\s+(?:ci|install|i)\b[^\n]*/g)].some(m=>!m[0].includes("--ignore-scripts"))&&!npmrcDisablesScripts(path))issues.push(`job ${job.name} runs npm without --ignore-scripts while holding publish credentials`);
    }
  }
  const publish=jobs.get("publish");
  if(!publish)issues.push("release workflow must define a publish job");
  else {
    const needs=extractNeeds(publish.block);for(const need of ["preflight","verify-apple"])if(!needs.has(need))issues.push("publish job must need "+need);
    if(!hasPackagesWrite(publish.block))issues.push("publish job must explicitly scope packages: write");
    const gateJobs=[...jobs.values()].filter(j=>j.block.includes("bash .claude/hooks/rules/ci-gate.sh"));
    if(!gateJobs.length)issues.push("release workflow must run the architecture gate before publishing");
    else {
      const reachable=transitiveNeeds(jobs,"publish");reachable.add("publish");
      if(!gateJobs.some(j=>reachable.has(j.name)))issues.push("publish job must depend (directly or transitively) on the job running the architecture gate");
      for(const job of gateJobs){const check=job.block.indexOf("./gradlew check");if(check!==-1&&job.block.indexOf("bash .claude/hooks/rules/ci-gate.sh")>check)issues.push(`job ${job.name} must run the architecture gate before ./gradlew check`);}
    }
  }return issues;
}
export function main(args=process.argv.slice(2)){
  const issues=validate(positionals(args)[0]||".github/workflows/release.yml");
  if(!issues.length){console.log("release workflow trust gate OK");return 0;}
  console.log("RELEASE WORKFLOW TRUST GATE FAILED:");for(const issue of issues)console.log("  - "+issue);
  return args.includes("--check")?1:0;
}
if(import.meta.main)process.exitCode=main();
