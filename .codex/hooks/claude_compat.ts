#!/usr/bin/env bun
/** Repo-local Codex adapter. It stays separate from the global adapter by design. */
import {isAbsolute} from "node:path";
import {homedir} from "node:os";
import {execute,isObject,ProcessTimeout,type Event,type Completed} from "../../.claude/hooks/lib/runtime.ts";
import {realPath} from "../../.claude/hooks/lib/path.ts";
export const TARGET_TIMEOUT_SECONDS=8;
export type PatchHunk={new_lines:string[];old_lines:string[];added_lines:string[]};
export type PatchFile={path:string;kind:string;new_lines:string[];old_lines:string[];hunks:PatchHunk[]};
const blocking=(reason:string):Completed=>({returncode:0,stdout:JSON.stringify({decision:"block",reason}),stderr:""});
export async function runOnce(target:string,payload:Event):Promise<Completed>{
  try{const r=await execute([process.execPath,target],{input:JSON.stringify(payload),timeout:TARGET_TIMEOUT_SECONDS*1000});if(r.stderr)process.stderr.write(r.stderr);return r;}
  catch(e){return blocking(`Local Claude hook target ${e instanceof ProcessTimeout?"timed out: ":"could not execute: "}${target}: ${e}`);}
}
function forwardIfBlocking(r:Completed){
  const out=r.stdout.trim();if(!out)return false;let payload:any;
  try{payload=JSON.parse(out);}catch{console.error(out);return false;}
  if(isObject(payload)&&(payload.decision==="block"||(isObject(payload.hookSpecificOutput)&&payload.hookSpecificOutput.permissionDecision==="deny"))){console.log(JSON.stringify(payload));return true;}return false;
}
function failClosedIfNonzero(r:Completed,target:string){if(r.returncode===0)return false;console.log(JSON.stringify({decision:"block",reason:`Local Claude PreToolUse hook exited nonzero: ${target} (exit ${r.returncode})`}));return true;}
export function parseApplyPatch(text:string):PatchFile[]{
  const files:PatchFile[]=[];let current:PatchFile|null=null,hunk:PatchHunk|null=null;
  const flushHunk=()=>{if(current&&hunk&&(hunk.old_lines.length||hunk.new_lines.length))current.hunks.push(hunk);hunk=null;};
  const flush=()=>{flushHunk();if(current)files.push(current);current=null;hunk=null;};
  const getHunk=()=>hunk??=( {old_lines:[],new_lines:[],added_lines:[]} );
  for(const raw of text.split(/\r\n|[\n\r]/)){
    const header=raw.match(/^\*\*\* (Add File|Update File|Delete File): (.*)$/);
    if(header){flush();current={path:header[2],kind:header[1]==="Add File"?"add":header[1]==="Update File"?"update":"delete",new_lines:[],old_lines:[],hunks:[]};continue;}
    if(raw.startsWith("*** Move to: ")){if(current){current.kind="move";current.path=raw.slice(13);}continue;}
    if(raw.startsWith("@@")){flushHunk();hunk={new_lines:[],old_lines:[],added_lines:[]};continue;}
    if(raw.startsWith("*** End Patch")){flush();continue;}
    if(!current)continue;
    if(current.kind==="add"&&raw.startsWith("+")){current.new_lines.push(raw.slice(1));continue;}
    if(raw.startsWith("+")){getHunk().new_lines.push(raw.slice(1));getHunk().added_lines.push(raw.slice(1));}
    else if(raw.startsWith("-"))getHunk().old_lines.push(raw.slice(1));
    else if(raw.startsWith(" ")){getHunk().old_lines.push(raw.slice(1));getHunk().new_lines.push(raw.slice(1));}
  }flush();return files;
}
export function patchText(data:Event){
  const input=data.tool_input;if(typeof input==="string")return input;if(!isObject(input))return "";
  for(const key of ["command","patch","input"])if(typeof input[key]==="string")return input[key];return "";
}
export function syntheticWriteEvents(data:Event){
  if(!["apply_patch","functions.apply_patch"].includes(data.tool_name))return [];
  const text=patchText(data);if(!text)return [];
  const cwd=String(data.cwd||process.cwd()),parsed=parseApplyPatch(text),events:Event[]=[];
  const path=(p:string)=>isAbsolute(p)?p:realPath(cwd,p);
  for(const f of parsed){
    const hookPath=path(f.path),edits=f.hunks.filter(h=>h.old_lines.length||h.new_lines.length).map(h=>({old_string:h.old_lines.join("\n"),new_string:h.new_lines.join("\n"),file_path:hookPath}));
    if(edits.length)events.push({...data,tool_name:"MultiEdit",tool_input:{file_path:hookPath,edits}});
  }
  for(const f of parsed){const hookPath=path(f.path);if(f.kind==="add")events.push({...data,tool_name:"Write",tool_input:{file_path:hookPath,content:f.new_lines.join("\n")}});else if(f.kind==="delete")events.push({...data,tool_name:"Write",tool_input:{file_path:hookPath,content:"",operation:"delete"}});}
  return events;
}
export async function runPretooluse(target:string,data:Event){
  data={...data,fleet_role:"builder"};
  const first=await runOnce(target,data);if(forwardIfBlocking(first)||failClosedIfNonzero(first,target))return 0;
  for(const event of syntheticWriteEvents(data)){const r=await runOnce(target,event);if(forwardIfBlocking(r)||failClosedIfNonzero(r,target))return 0;}return 0;
}
export async function main(args=process.argv.slice(2)){
  if(args.length!==2){console.error("usage: claude_compat.ts <lifecycle> <target_hook_script>");return 2;}
  const lifecycle=args[0].toLowerCase(),target=args[1].replace(/^~(?=\/|$)/,homedir());
  if(lifecycle!=="pretooluse"){console.log(blocking("Unsupported local Claude hook lifecycle for Codex adapter: "+lifecycle).stdout);return 0;}
  let data:any;try{data=JSON.parse(await Bun.stdin.text());}catch{console.log(blocking("Local Claude PreToolUse hook received invalid JSON input.").stdout);return 0;}
  if(!isObject(data)){console.log(blocking("Local Claude PreToolUse hook received a non-object JSON event.").stdout);return 0;}
  return runPretooluse(target,data);
}
if(import.meta.main)process.exitCode=await main();
