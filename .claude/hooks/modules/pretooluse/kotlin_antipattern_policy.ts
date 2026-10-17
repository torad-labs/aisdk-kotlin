/** Incremental structural Kotlin rules, including the opt-in lane and registry-approved fixes. */
import {extname} from "node:path";
import {HookResult} from "../../orchestrator/result.ts";
import {ROOT,readText,readOrEmpty,files,stem,inside,resolveEventPath,isObject,tempFile,cleanup,execute,astGrepBinary,type Event} from "../../lib/runtime.ts";
export const MODULE_ORDER=10;
export const RULES_ROOT=ROOT+"/.rules/kotlin/ast-grep";
export const AUTOFIX_REGISTRY=RULES_ROOT+"/registry.json";
export type Hit={rule_id:string;severity:string;text:string;line:number;column:number};
export type Change={file_path:string;old_text:string;new_text:string};
type Suggestion={file_path:string;fixed_text:string;counts:Record<string,number>};
const incomplete=(detail:string)=>new HookResult("block","REPO HOOK POLICY INCOMPLETE\n\n"+detail,"kotlin_antipattern_policy");
export const applies=(d:Event)=>["Write","Edit","MultiEdit"].includes(d.tool_name);
export function isLibrarySource(p:string){const path=resolveEventPath(p,ROOT);return !inside(path,ROOT+"/samples")&&!inside(path,ROOT+"/smoke-tests");}
export function rulesForPath(rules:string[],p:string){
  if(["/jvmMain/","/jvmTest/","/androidMain/","/jvmAndAndroidMain/","/androidUnitTest/","/androidInstrumentedTest/"].some(s=>p.includes(s)))
    rules=rules.filter(r=>!["no-java-import","no-thread-sleep","no-string-format","no-print-stack-trace"].includes(stem(r)));
  if(["/jvmTest/","/androidUnitTest/","/androidInstrumentedTest/"].some(s=>p.includes(s)))return [];
  if(p.includes("/commonTest/"))rules=rules.filter(r=>stem(r)==="no-camelcase-top-level-function");
  return rules;
}
export function changes(input:Event):Change[]{
  const file_path=String(input.file_path||""),old_text=readOrEmpty(file_path);
  if(typeof input.content==="string")return [{file_path,old_text,new_text:input.content}];
  if(typeof input.new_string==="string"){
    const old=typeof input.old_string==="string"?input.old_string:"";
    return [{file_path,old_text:old&&old_text.includes(old)?old_text:old,new_text:old&&old_text.includes(old)?old_text.replace(old,()=>input.new_string):input.new_string}];
  }
  if(Array.isArray(input.edits)){
    let text=old_text,all=true;
    for(const e of input.edits){if(!isObject(e))continue;const old=typeof e.old_string==="string"?e.old_string:"",next=typeof e.new_string==="string"?e.new_string:"";if(old&&text.includes(old))text=text.replace(old,()=>next);else all=false;}
    if(all)return [{file_path,old_text,new_text:text}];
    return input.edits.filter(e=>isObject(e)&&typeof e.new_string==="string").map(e=>({file_path,old_text:typeof e.old_string==="string"?e.old_string:"",new_text:e.new_string}));
  }return [];
}
export function identity(text:string){return text.split("\n").map(s=>s.trim()).find(Boolean)||text.trim();}
export function ruleFiles(root=RULES_ROOT){return [...files(root+"/rules"),...files(root+"/rules-style")].filter(p=>p.endsWith(".yaml")&&!stem(p).startsWith("disabled_")).sort();}
export function ruleSeverities(rules:string[]){
  const out:Record<string,string>=Object.create(null);
  for(const p of rules){let id:string|undefined,severity="warning";try{for(const raw of readText(p).split("\n")){const line=raw.trim();if(line.startsWith("id:"))id=line.slice(3).trim();else if(line.startsWith("severity:"))severity=line.slice(9).trim();}}catch{continue;}if(id)out[id]=severity;}
  return out;
}
export function autofixRuleIds(registry=AUTOFIX_REGISTRY):[Set<string>,string|null] {
  let payload:any;try{payload=JSON.parse(readText(registry));}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [new Set(),null];return [new Set(),"Malformed Kotlin autofix registry: "+e];}
  const entries=isObject(payload)&&"autofix" in payload?payload.autofix:Array.isArray(payload)?payload:null;
  if(entries===null)return [new Set(),"Malformed Kotlin autofix registry: expected {autofix: [...]} or a JSON list."];
  if(!Array.isArray(entries))return [new Set(),"Malformed Kotlin autofix registry: 'autofix' must be a list."];
  const ids=new Set<string>();for(const [i,e] of entries.entries()){const id=typeof e==="string"?e:isObject(e)&&typeof e.id==="string"?e.id:null;if(id===null)return [new Set(),`Malformed Kotlin autofix registry: entry ${i+1} must name a rule id.`];if(ids.has(id))return [new Set(),`Malformed Kotlin autofix registry: duplicate rule id ${id}.`];ids.add(id);}
  return [ids,null];
}
export async function scan(binary:string,rules:string[],severities:Record<string,string>,content:string):Promise<Hit[]>{
  if(!content.trim())return [];
  let p:string|undefined,config:string|undefined;const hits:Hit[]=[];
  try {
    p=tempFile(content,".kt");
    if(!rules.length)return [];
    // One native scan keeps the unchanged local budget viable. A malformed
    // sibling still falls back to the original per-rule isolation below.
    config=tempFile(rules.map(readText).join("\n---\n"),".yaml");
    try{
      const batch=await execute([binary,"scan","--rule",config,p,"--json=compact"],{timeout:5000});
      if([0,1].includes(batch.returncode)){
        const payload=JSON.parse(batch.stdout.trim()||"[]");
        if(Array.isArray(payload)){
          const order=new Map(rules.map((rule,i)=>[stem(rule),i]));
          for(const item of payload){
            if(!isObject(item))continue;const start=item.range?.start||{};if(!isObject(start))continue;
            const id=String(item.ruleId||"");hits.push({rule_id:id,severity:severities[id]||"warning",text:String(item.text||"").trim(),line:Number(start.line||0),column:Number(start.column||0)});
          }
          return hits.sort((a,b)=>(order.get(a.rule_id)??1000)-(order.get(b.rule_id)??1000)||a.line-b.line||a.column-b.column);
        }
      }
    }catch{/* Fall back to independently runnable rules, as in the Python chain. */}
    for(const rule of rules){
      const r=await execute([binary,"scan","--rule",rule,p,"--json=compact"],{timeout:5000});if(![0,1].includes(r.returncode))continue;
      let payload:any;try{payload=JSON.parse(r.stdout.trim()||"[]");}catch{continue;}if(!Array.isArray(payload))continue;
      for(const item of payload){if(!isObject(item))continue;const start=item.range?.start||{};if(!isObject(start))continue;const id=String(item.ruleId||"");hits.push({rule_id:id,severity:severities[id]||"warning",text:String(item.text||"").trim(),line:Number(start.line||0),column:Number(start.column||0)});}
    }
  }catch{/* Preserve the original partial-hit scanner's tolerant subprocess policy. */}
  finally {if(p)cleanup(p);if(config)cleanup(config);}
  return hits;
}
export async function introduced(binary:string,rules:string[],severities:Record<string,string>,oldText:string,newText:string){
  const old=await scan(binary,rules,severities,oldText),next=await scan(binary,rules,severities,newText);
  const counts=new Map<string,number>(),seen=new Map<string,number>(),key=(h:Hit)=>JSON.stringify([h.rule_id,identity(h.text)]);
  for(const h of old)counts.set(key(h),(counts.get(key(h))||0)+1);
  return next.filter(h=>{const k=key(h),n=(seen.get(k)||0)+1;seen.set(k,n);return n>(counts.get(k)||0);});
}
async function autofixSuggestion(binary:string,rules:string[],change:Change):Promise<[Suggestion|null,string|null]>{
  let p:string|undefined;
  try{
    p=tempFile(change.new_text,".kt");const counts:Record<string,number>=Object.create(null);
    for(const rule of rules){const before=await scan(binary,[rule],{[stem(rule)]:"error"},change.new_text);if(!before.length)continue;
      const r=await execute([binary,"scan","--rule",rule,"--update-all",p],{timeout:5000});if(![0,1].includes(r.returncode))return [null,`ast-grep autofix failed for ${stem(rule)}.`];counts[stem(rule)]=before.length;
    }
    if(!Object.keys(counts).length)return [null,null];
    const fixed=readText(p);if(fixed===change.new_text)return [null,"autofix registry rule matched but did not change the proposed Kotlin content."];
    return [{file_path:change.file_path,fixed_text:fixed,counts},null];
  }catch(e){return [null,"ast-grep autofix failed: "+e];}finally{if(p)cleanup(p);}
}
type Located=[string,Hit];
const loc=([p,h]:Located)=>`${p}:${h.line+1}:${h.column+1}  [${h.rule_id}]  ${h.text.split("\n")[0].slice(0,100)}`;
function blockMessage(blocks:Located[],warns:Located[]){
  const lines=["REPO KOTLIN ANTI-PATTERN POLICY — BLOCKED","","This edit introduces a Kotlin anti-pattern this repository forbids (see docs/reports/bad-practices-catalog.md).","Make illegal states unrepresentable instead of guarding them at runtime / through a broken channel.","","Introduced (must fix before this edit is allowed):",...blocks.map(h=>"  - "+loc(h))];
  if(warns.length)lines.push("","Also flagged (non-blocking, but please address):",...warns.map(h=>"  - "+loc(h)));return lines.join("\n");
}
function warnMessage(warns:Located[]){return ["REPO KOTLIN ANTI-PATTERN POLICY — WARNING","This edit introduces patterns the catalog discourages (docs/reports/bad-practices-catalog.md):",...warns.map(h=>"  - "+loc(h))].join("\n");}
function autofixMessage(suggestions:Suggestion[],blocks:Located[],warns:Located[]){
  const lines=["REPO KOTLIN ANTI-PATTERN POLICY — AUTOFIX AVAILABLE","","A registry-approved ast-grep fix can rewrite this edit, but this hook channel cannot mutate the pending tool input.","Use the corrected content below, then retry the edit. Pre-commit applies the same registry fixes and fails for review/restage.","","Autofixable introduced sites:"];
  for(const s of suggestions){for(const id of Object.keys(s.counts).sort())lines.push(`  - ${s.file_path}: [${id}] fixed ${s.counts[id]} site(s)`);lines.push("",`Corrected content for ${s.file_path}:`,"\`\`\`kotlin",s.fixed_text.trimEnd(),"\`\`\`");}
  if(blocks.length)lines.push("","Other introduced blocking violations still need manual repair:",...blocks.map(h=>"  - "+loc(h)));
  if(warns.length)lines.push("","Also flagged (non-blocking, but please address):",...warns.map(h=>"  - "+loc(h)));
  return lines.join("\n");
}
export async function run(data:Event, options:{rulesRoot?:string;registry?:string;binary?:string|null}={}):Promise<HookResult|null>{
  const binary=options.binary===undefined?astGrepBinary():options.binary;
  if(!binary)return incomplete("ast-grep is required for the Kotlin anti-pattern policy and was not found on PATH.");
  const rules=ruleFiles(options.rulesRoot);if(!rules.length)return incomplete("No ast-grep rule files found under .rules/kotlin/ast-grep/.");
  const input=data.tool_input||{};if(!isObject(input))return null;
  const severities=ruleSeverities(rules),[ids,error]=autofixRuleIds(options.registry);
  if(error)return incomplete(error);
  const suggestions:Suggestion[]=[],blocks:Located[]=[],warns:Located[]=[];
  for(const change of changes(input)){
    if(extname(change.file_path).toLowerCase()!==".kt"||!isLibrarySource(change.file_path))continue;
    let applicable=rulesForPath(rules,change.file_path);const fixes=applicable.filter(r=>ids.has(stem(r)));
    if(fixes.length&&(await introduced(binary,fixes,severities,change.old_text,change.new_text)).length){
      const [suggestion,error]=await autofixSuggestion(binary,fixes,change);if(error)return incomplete(error);
      if(suggestion){suggestions.push(suggestion);applicable=applicable.filter(r=>!ids.has(stem(r)));}
    }
    for(const hit of await introduced(binary,applicable,severities,change.old_text,change.new_text))(hit.severity==="error"?blocks:warns).push([change.file_path,hit]);
  }
  const kind=suggestions.length||blocks.length?"block":warns.length?"warn":null;
  return kind?new HookResult(kind,suggestions.length?autofixMessage(suggestions,blocks,warns):blocks.length?blockMessage(blocks,warns):warnMessage(warns),"kotlin_antipattern_policy"):null;
}
