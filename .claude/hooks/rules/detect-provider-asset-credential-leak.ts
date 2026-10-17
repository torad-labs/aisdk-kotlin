#!/usr/bin/env bun
import {existsSync,writeFileSync} from "node:fs";
import {relative} from "node:path";
import {ROOT,files,readText} from "../lib/runtime.ts";
const word="[\\p{L}\\p{N}_]";
const response=new RegExp("(?<!"+word+")("+word+"*[Pp]ollResult\\."+word+"+|"+word+"*(imageUrl|audioUrl|videoUrl|assetUrl|downloadUrl|fileUrl|sampleUrl)(?!"+word+")|"+word+"*[Rr]esult\\.(sample|url)(?!"+word+")|"+word+"*[Rr]esponse\\.(url|sample)(?!"+word+"))","u");
const header=/(?<![\p{L}\p{N}_])(?:headers|requestHeaders|callHeaders)(?![\p{L}\p{N}_])/u;
const helpers=["DownloadImage","GetBinary","getFacadeBinary","downloadImage","downloadBinary"];
export const siteKey=(p:string,text:string)=>p+"::"+text.trim().split(/\s+/u).join(" ");
export function offendingSites(root=ROOT,sourceRoot=root+"/src/commonMain/kotlin"):[string,number,string][]{
  const found:[string,number,string][]=[];
  for(const path of files(sourceRoot,true).filter(p=>p.endsWith(".kt"))){
    const lines=readText(path).split("\n");
    for(const [i,line] of lines.entries()){
      if(!helpers.some(h=>line.includes(h))||line.includes("fun "))continue;
      const call=lines.slice(i,i+4).join(" ");
      if(response.test(call)&&header.test(call))found.push([relative(root,path),i+1,line.trim().slice(0,100)]);
    }
  }return found;
}
export function main(args=process.argv.slice(2)){
  const path=import.meta.dir+"/provider-asset-download-allowlist.json",current=offendingSites(),data=existsSync(path)?JSON.parse(readText(path)):{schemaVersion:1,reviewedCredentialForwardingSites:{}},reviewed=data.reviewedCredentialForwardingSites||{};
  if(args.includes("--update")){
    data.reviewedCredentialForwardingSites=Object.fromEntries(current.map(([rel,,src])=>{const k=siteKey(rel,src);return [k,reviewed[k]??"UNREVIEWED — say why credentials may reach this provider URL"];}));
    writeFileSync(path,JSON.stringify(data,null,2)+"\n");console.log(`credential-forwarding allowlist re-seeded with ${current.length} site(s)`);return 0;
  }
  const unregistered=current.filter(([rel,,src])=>!(siteKey(rel,src) in reviewed));
  if(unregistered.length){console.log("provider asset-download credential gate FAILED:");for(const [rel,line,src] of unregistered)console.log(`  ${rel}:${line} sends caller headers to a response-derived URL — ${src}`);console.log("\n  A URL that came from a provider response is not a destination you control.\n  Download with NO caller headers (Fal/Luma/Replicate/xAI all do), or route through\n  the per-hop origin policy, or register the site with a reason if it is genuinely\n  same-origin. Naming the credential headers to strip is NOT a fix: that denylist\n  shape is what leaked twice already.");return 1;}
  console.log(`provider asset-download credential gate OK: ${current.length} forwarding site(s), all reviewed`);return 0;
}
if(import.meta.main)process.exitCode=main();
