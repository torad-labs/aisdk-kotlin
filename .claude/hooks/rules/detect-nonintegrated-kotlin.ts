#!/usr/bin/env bun
import {existsSync,writeFileSync} from "node:fs";
import {files,readText} from "../lib/runtime.ts";
const sourceSets=new Set(["commonMain","jvmMain","jvmAndAndroidMain","androidMain","nativeMain"]);
const allow=new Set(["UrlOps","FacadeSupport","FacadeHttp","GoogleHttp","BedrockHttp","TypedJsonOps"]);
export function candidates(src:string){
  const corpus=new Map(files(src,true).filter(p=>p.endsWith(".kt")&&p.split("/").some(s=>sourceSets.has(s))).map(p=>[p,readText(p)]));
  const out=new Map<string,string[]>();
  for(const [p,text] of corpus)for(const line of text.split("\n")){
    const m=line.match(/^\s*internal (?:sealed |abstract |open |data |value )*(?:class|object|interface|fun|val|typealias)\s+([A-Za-z][A-Za-z0-9_]*)/);
    if(!m||allow.has(m[1])||m[1].length<4)continue;
    const name=m[1],pattern=new RegExp("(?<![\\p{L}\\p{N}_])"+name+"(?![\\p{L}\\p{N}_])","gu");
    const refs=[...corpus.values()].reduce((n,t)=>n+[...t.matchAll(pattern)].length,0);
    if(refs<=1){const rel=p.split("/ai/torad/aisdk/").at(-1)!;out.set(rel,[...(out.get(rel)||[]),name]);}
  }return out;
}
export function main(args=process.argv.slice(2)){
  const grouped=candidates(args[0]||"src"),found=new Set([...grouped].flatMap(([p,names])=>names.map(n=>p+"::"+n))),path=import.meta.dir+"/nonintegrated-baseline.txt";
  if(args.includes("--update-baseline")){writeFileSync(path,[...found].sort().join("\n")+(found.size?"\n":""));console.log(`wrote baseline: ${found.size} grandfathered internal non-integrated declarations`);return 0;}
  if(args.includes("--check")){
    const baseline=new Set(existsSync(path)?readText(path).split("\n").map(l=>l.trim()).filter(Boolean):[]),fresh=[...found].filter(s=>!baseline.has(s)).sort();
    if(fresh.length){console.log(`NON-INTEGRATED GATE FAILED: ${fresh.length} NEW internal declaration(s) referenced nowhere in-module:`);for(const s of fresh)console.log("  - "+s);console.log("\nWire it into a real flow, or delete it. (If genuinely intended, add to nonintegrated-baseline.txt with justification.)");return 1;}
    console.log(`non-integrated gate OK: no new internal dead declarations (baseline grandfathers ${baseline.size})`);return 0;
  }
  console.log(`=== NON-INTEGRATED CANDIDATES (internal-only, heuristic): ${found.size} ===`);
  for(const p of [...grouped.keys()].sort())console.log("  "+p+": "+grouped.get(p)!.sort().join(", "));
  console.log("\nNote: heuristic — verify each (may be expect/actual or reflection) before removing.");return 0;
}
if(import.meta.main)process.exitCode=main();
