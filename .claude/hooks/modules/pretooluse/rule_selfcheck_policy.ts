import {existsSync,statSync} from "node:fs";
import {basename,extname} from "node:path";
import {HookResult} from "../../orchestrator/result.ts";
import {ROOT,eventCwd,resolveEventPath,readText,isObject,tempFile,cleanup,inside,stem,ProcessTimeout,type Event} from "../../lib/runtime.ts";
import {parses,scan,writeKt,astGrepBinary,ruleYamlMatches} from "../../rules/validate_rules.ts";
export const MODULE_ORDER=30,MODULE_NAME="rule_selfcheck_policy";
export const MANIFEST_PATH=ROOT+"/.claude/hooks/rules/manifest.json";
const dirs=[ROOT+"/.rules/kotlin/ast-grep/rules",ROOT+"/.rules/kotlin/ast-grep/rules-style"];
const block=(s:string)=>new HookResult("block",s,MODULE_NAME),warn=(s:string)=>new HookResult("warn",s,MODULE_NAME);
export const applies=(d:Event)=>["Write","Edit","MultiEdit"].includes(d.tool_name)&&targetPaths(d).length>0;
function targetPaths(d:Event){
  const input=d.tool_input||{},raw=[input.file_path];
  if(d.tool_name==="MultiEdit")for(const e of input.edits||[])if(e?.file_path)raw.push(e.file_path);
  return [...new Set(raw.filter(Boolean).map(p=>resolveEventPath(String(p),eventCwd(d))))].filter(p=>p===MANIFEST_PATH||(extname(p)===".yaml"&&dirs.some(dir=>existsSync(dir)&&inside(p,dir))));
}
export function postEditContent(d:Event,path:string):string|null{
  const input=d.tool_input||{};if(d.tool_name==="Write")return String(input.content||"");
  let text:string;try{text=readText(path);}catch{return null;}
  for(const e of d.tool_name==="Edit"?[input]:input.edits||[]){
    if(e.file_path&&resolveEventPath(String(e.file_path),eventCwd(d))!==path)continue;
    const old=String(e.old_string||""),next=String(e.new_string||"");if(!old)return null;
    if(e.replace_all)text=text.split(old).join(next);else if(text.includes(old))text=text.replace(old,()=>next);else return null;
  }return text;
}
export function checkManifest(post:string){
  let entries:any;try{entries=JSON.parse(post);}catch(e){return block("RULE SELF-CHECK: manifest.json would not parse: "+e);}
  if(!Array.isArray(entries))return block("RULE SELF-CHECK: manifest.json must be a list of rule entries.");
  const dangling=entries.filter(e=>isObject(e)&&!dirs.some(d=>{try{return statSync(d+"/"+String(e.id??"")+".yaml").isFile();}catch{return false;}})).map(e=>String(e.id));
  return dangling.length?block("RULE SELF-CHECK: manifest entries reference nonexistent rule files: "+dangling.slice(0,5).join(", ")+". Fix the ids or add the rules."):null;
}
function manifestEntry(id:string){let entries:any;try{entries=JSON.parse(readText(MANIFEST_PATH));}catch{return null;}return entries.find((e:any)=>isObject(e)&&e.id===id)||null;}
export async function checkRuleFile(path:string,post:string){
  const binary=astGrepBinary();if(!binary)return null;
  const id=stem(path),rule=tempFile(post,".yaml"),probe=writeKt("val probe = 1\n");
  try{
    const [rc,,stderr]=await scan(binary,rule,probe,2000);
    if(!parses(stderr,rc))return block(`RULE SELF-CHECK: \`${basename(path)}\` would no longer parse under ast-grep after this edit:\n  ${stderr.split("\n").find(l=>l.trim())?.trim()||"exit "+rc}\nFix the rule YAML; do not commit a gate that cannot fire.`);
    const entry=manifestEntry(id);
    if(!entry)return warn(`RULE SELF-CHECK: \`${id}\` has no fixture in manifest.json — the rule parses but is unproven (LP-1). Add a badExample/goodExample pair (see GH-09; scaffold via validate_rules).`);
    if(entry.badExample){
      const bad=writeKt(String(entry.badExample));let count:number;try{[,count]=await scan(binary,rule,bad,2000);}finally{cleanup(bad);}
      if(count===0)return block(`RULE SELF-CHECK: after this edit \`${id}\` no longer matches its own badExample fixture — the gate would go silently inert. Fix the rule or update the fixture deliberately (never to force green).`);
    }
    if(entry.goodExample){
      const good=writeKt(String(entry.goodExample));let count:number;try{[,count]=await scan(binary,rule,good,2000);}finally{cleanup(good);}
      if(count>0)return block(`RULE SELF-CHECK: after this edit \`${id}\` matches its goodExample fixture — the gate would misfire on compliant code (misfires invite dodges, LP-3). Fix the rule.`);
    }
    if(typeof entry.yaml==="string"&&!ruleYamlMatches(entry.yaml,post))return warn(`RULE SELF-CHECK: manifest.json carries a stale copy of \`${id}\` — re-sync the manifest \`yaml\` field with the rule file so semantic validation tests what actually runs.`);
  }catch(e){if(e instanceof ProcessTimeout)return warn(`RULE SELF-CHECK: selfcheck budget exceeded; ci-gate backstops \`${basename(path)}\`.`);throw e;}
  finally{cleanup(rule,probe);}return null;
}
export async function run(d:Event){
  let first:HookResult|null=null;
  for(const p of targetPaths(d)){const post=postEditContent(d,p);if(post===null)continue;const r=p===MANIFEST_PATH?checkManifest(post):await checkRuleFile(p,post);if(r?.kind==="block")return r;if(r&&!first)first=r;}
  return first;
}
