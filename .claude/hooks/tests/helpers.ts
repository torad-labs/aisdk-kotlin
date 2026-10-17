import {setDefaultTimeout} from "bun:test";
setDefaultTimeout(120000);
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {ROOT,execute,type Event,type Completed} from "../lib/runtime.ts";
export {ROOT,execute};
export const TARGET=ROOT+"/.claude/hooks/orchestrator/pretooluse.ts";
export const ADAPTER=ROOT+"/.codex/hooks/claude_compat.ts";
export const VALIDATOR=ROOT+"/.claude/hooks/rules/validate_rules.ts";
export const tempDir=()=>mkdtempSync(tmpdir()+"/aisdk-hook-test-");
export const remove=(p:string)=>rmSync(p,{recursive:true,force:true});
export const put=(p:string,text:string)=>{mkdirSync(p.slice(0,p.lastIndexOf("/")),{recursive:true});writeFileSync(p,text);return p;};
export function cleanEnv(){
  const env={...process.env};for(const k of Object.keys(env))if(/^GIT_(?:DIR$|WORK_TREE$|INDEX_FILE$|PREFIX$|OBJECT_DIRECTORY$|ALTERNATE_OBJECT_DIRECTORIES$|AUTHOR_|COMMITTER_)/.test(k))delete env[k];return env;
}
export const cli=(path:string,args:string[]=[],input?:unknown,env=cleanEnv())=>execute([process.execPath,path,...args],{cwd:ROOT,input:input===undefined?undefined:typeof input==="string"?input:JSON.stringify(input),timeout:120000,env});
export const hook=(event:Event,env=cleanEnv())=>cli(TARGET,[],event,env);
export const adapter=(patch:string,tool="apply_patch")=>cli(ADAPTER,["pretooluse",TARGET],{tool_name:tool,cwd:ROOT,tool_input:{command:patch}});
export function blocked(r:Completed){try{const p=JSON.parse(r.stdout);return p?.decision==="block"||p?.hookSpecificOutput?.permissionDecision==="deny";}catch{return false;}}
