import {basename} from "node:path";
import {listFiles, isObject, ROOT, type Event} from "../lib/runtime.ts";
import {HookResult} from "./result.ts";

export const LIMIT_SECONDS = 9;
type Loaded = {path:string; module?:any; error?:unknown; order:number};
/** Local policy intentionally differs from the global fail-open chain. */
export async function runLifecycle(lifecycle: "pretooluse" | "userpromptsubmit", data: Event, modulesDir = ROOT+"/.claude/hooks/modules/"+lifecycle, limitSeconds = LIMIT_SECONDS): Promise<{stdout:string;stderr:string}> {
  const started=performance.now(), errors:string[]=[], notes:string[]=[], warnings:string[]=[];
  const loaded:Loaded[]=[];
  const block=(reason:string)=>({stdout:JSON.stringify({decision:"block",reason}),stderr:warnings.join("")});
  let paths:string[];
  try {
    paths=listFiles(modulesDir).filter(p=>p.endsWith(".ts")&&!basename(p).startsWith("disabled_")&&basename(p)!=="__init__.ts");
  } catch(error) {
    warnings.push(String((error as Error)?.stack||error)+"\n");
    if(lifecycle==="pretooluse")return block("REPO HOOK POLICY INCOMPLETE\n\nLocal PreToolUse module discovery failed.");
    return {stdout:"",stderr:warnings.join("")};
  }
  for(const path of paths){
    try {const module=await import(path);loaded.push({path,module,order:Number.isInteger(module.MODULE_ORDER)?module.MODULE_ORDER:1000});}
    catch(error){loaded.push({path,error,order:1000});}
  }
  loaded.sort((a,b)=>a.order-b.order||(basename(a.path)<basename(b.path)?-1:basename(a.path)>basename(b.path)?1:0));
  for(const entry of loaded){
    if((performance.now()-started)/1000>limitSeconds){
      if(lifecycle==="pretooluse")return block("REPO HOOK POLICY INCOMPLETE\n\nLocal PreToolUse policy exceeded its time budget.");
      break;
    }
    try {
      if(entry.error)throw entry.error;
      const m=entry.module;
      if(typeof m.applies==="function"&&!await m.applies(data))continue;
      if(typeof m.run!=="function")throw new Error("missing run");
      const result=await m.run(data);
      if(result!=null&&!(result instanceof HookResult))throw new Error("bad result");
      if(result==null)continue;
      if(lifecycle==="pretooluse"){
        if(result.kind==="block")return block(result.payload);
        if(result.kind==="warn")warnings.push(result.payload.trimEnd()+"\n");
      }else if(result.kind==="block"||result.kind==="warn")notes.push(result.payload.trimEnd());
    }catch(error){
      warnings.push(String((error as Error)?.stack||error)+"\n");
      errors.push(basename(entry.path,".ts"));
    }
  }
  if(lifecycle==="pretooluse"&&errors.length)return block("REPO HOOK POLICY INCOMPLETE\n\nLocal PreToolUse module error(s): "+errors.slice(0,5).join(", ")+".");
  return {stdout:notes.length?JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:notes.join("\n\n")}}):"",stderr:warnings.join("")};
}
export async function main(lifecycle:"pretooluse"|"userpromptsubmit") {
  let data:unknown;try{data=JSON.parse(await Bun.stdin.text());}catch{return;}
  if(!isObject(data))return;
  const result=await runLifecycle(lifecycle,data);
  if(result.stderr)process.stderr.write(result.stderr);
  if(result.stdout)process.stdout.write(result.stdout);
}
