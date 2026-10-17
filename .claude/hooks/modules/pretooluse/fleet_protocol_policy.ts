/** Native fleet protocol. Dynamic shell substitution and Git aliases remain heuristic limits. */
import {basename} from "node:path";
import {statSync} from "node:fs";
import {HookResult} from "../../orchestrator/result.ts";
import {ROOT, eventCwd, resolveEventPath, execute, type Event} from "../../lib/runtime.ts";
import {shellSplit,shellQuote} from "../../lib/shell.ts";
export const MODULE_ORDER=20, MODULE_NAME="fleet_protocol_policy";
export const WRITE_TOOLS=new Set(["Write","Edit","MultiEdit","NotebookEdit"]);
export const SHELL_TOOLS=new Set(["Bash","shell","local_shell","exec_command","functions.shell"]);
const PATCH_TOOLS=new Set(["apply_patch","functions.apply_patch"]);
const OWNED=["docs/audit-remediation-backlog.md","docs/gate-hardening-backlog.md",".claude/PLAN.md"];
const READ_ONLY=new Set(["cat","less","head","tail","grep","rg","diff","wc","md5sum","sha256sum"]);
const MESSAGE_OPTIONS=new Set(["-m","--message","-F"]);
export type CommandSegment={tokens:string[]};
export type GitCommand={tokens:string[];subcommand:string;args:string[];cwd:string;head_args:string[]};
export const applies=(data:Event)=>WRITE_TOOLS.has(data.tool_name)||SHELL_TOOLS.has(data.tool_name)||PATCH_TOOLS.has(data.tool_name);
const block=(message:string)=>new HookResult("block",message,MODULE_NAME);
export async function run(data:Event) {
  const builder=data.fleet_role==="builder", tool=data.tool_name, input=data.tool_input||{};
  if(WRITE_TOOLS.has(tool)){
    const owned=ownedMatch(String(input.file_path||input.notebook_path||""));
    return builder&&owned?block(`FLEET PROTOCOL: \`${owned}\` is orchestrator-owned.\nThe builder never edits or stages the backlog/plan ledgers — report your status via torad-fleet sendMessage to aisdk-orchestrator instead; the orchestrator records it.`):null;
  }
  if(PATCH_TOOLS.has(tool)){
    const owned=patchTargetPaths(commandText(input)).map(ownedMatch).find(Boolean);
    return builder&&owned?block(`FLEET PROTOCOL: this patch touches orchestrator-owned \`${owned}\`.\nRemove it from the patch; report via sendMessage instead.`):null;
  }
  const command=commandText(input);if(!command)return null;
  let [segments,failed]=commandSegments(command);
  if(failed)return builder?block("FLEET PROTOCOL: could not parse this builder shell command safely. Use a simpler command shape or split it into explicit tool calls so the fleet guards can inspect it."):null;
  [segments,failed]=expandNestedShellSegments(segments,data);
  if(failed&&builder)return block("FLEET PROTOCOL: could not parse this nested builder shell command safely. Use a simpler command shape or split it into explicit tool calls so the fleet guards can inspect it.");
  const gitCommands=segments.map(s=>gitCommand(s.tokens,data)).filter((g):g is GitCommand=>!!g);
  for(const git of gitCommands){
    const args=argsWithoutMessage(git.args);
    if(["commit","push"].includes(git.subcommand)&&(args.includes("--no-verify")||args.includes("-n")))
      return block("GATE POLICY: `--no-verify` is never allowed (CLAUDE.md working agreement). Fix the failing gate; do not bypass it.");
    if(git.subcommand==="push"&&forbiddenForcePush(args))
      return block("HISTORY SAFETY: bare `git push --force` or `+refspec` is not allowed. Use `--force-with-lease=<branch>:<expected-sha>` after verifying the remote tip, so a concurrent push cannot be clobbered.");
    if(git.subcommand==="commit"&&args.includes("--amend")&&await headIsPublished(git))
      return block("HISTORY SAFETY: HEAD is already on origin — amending it forks published history (this raced once on 2026-07-02). Make a follow-up commit instead, or coordinate a lease-guarded rewrite with the orchestrator.");
  }
  if(!builder)return null;
  for(const segment of segments){
    const git=gitCommand(segment.tokens,data);
    const tokens=git?["git",git.subcommand,...argsWithoutMessage(git.args)]:segment.tokens;
    const owned=tokens.map(ownedTokenMatch).find(Boolean);
    if(owned&&!isReadOnly(segment,data))return block(`FLEET PROTOCOL: \`${owned}\` is orchestrator-owned. The builder may read it, but must not write, stage, restore, or commit it. Report status via sendMessage instead.`);
  }
  for(const git of gitCommands){
    if(git.subcommand==="push")return block("FLEET PROTOCOL: the builder never pushes. Commit locally and report the SHA via sendMessage to aisdk-orchestrator; the orchestrator reviews, then pushes.");
    if(git.subcommand==="add"&&broadAdd(git))return block("FLEET PROTOCOL: builder staging must be explicit-file staging. `git add .`, `git add -A/--all`, `git add -u/--update`, and directory operands are blocked.");
    if(git.subcommand==="commit"&&commitUsesAll(git.args))return block("FLEET PROTOCOL: `git commit -a/-am` is blocked for builders. Stage explicit files first so orchestrator-owned ledgers cannot be swept in.");
  }
  return null;
}
export function patchTargetPaths(text:string) {return text.split(/\r\n|[\n\r]/).filter(l=>/^\*\*\* (?:Add File|Update File|Delete File|Move to): /.test(l)).map(l=>l.slice(l.indexOf(": ")+2));}
export function commandText(input:any):string {
  const raw=input?.command??"";
  if(Array.isArray(raw)){
    const parts=raw.map(String);
    if(parts.length&&["bash","sh","zsh"].includes(basename(parts[0])))
      for(let i=0;i<parts.length-1;i++)if(parts[i].startsWith("-")&&parts[i].replace(/^-+/,"").includes("c"))return parts[i+1];
    return parts.map(shellQuote).join(" ");
  }
  return String(raw);
}
export function stripHeredocBodies(text:string):string {
  const output:string[]=[], pending:{delimiter:string;tabs:boolean}[]=[];
  for(const line of text.match(/[^\n]*\n|[^\n]+$/g)||[]){
    if(pending.length){let candidate=line.replace(/[\r\n]+$/,"");if(pending[0].tabs)candidate=candidate.replace(/^\t+/,"");if(candidate===pending[0].delimiter)pending.shift();continue;}
    output.push(line);
    for(const m of line.matchAll(/<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/g))pending.push({delimiter:m[1]??m[2]??m[3],tabs:m[0].startsWith("<<-")});
  }
  return output.join("");
}
export function commandSegments(command:string):[CommandSegment[],boolean] {
  const text=stripHeredocBodies(command), raw:string[]=[];
  let current="",quote:string|null=null,escaped=false;
  for(let i=0;i<text.length;i++){
    const char=text[i];
    if(escaped){current+=char;escaped=false;continue;}
    if(char==="\\"&&quote!=="'"){current+=char;escaped=true;continue;}
    if(quote){current+=char;if(char===quote)quote=null;continue;}
    // A quote in a shell comment must not hide the command on the next line.
    if(char==="#"&&(i===0||/[ \t\r\n;]/.test(text[i-1]))){while(i<text.length&&text[i]!=="\n")i++;raw.push(current);current="";continue;}
    if(char==="'"||char==='"'){quote=char;current+=char;continue;}
    if(char===";"||char==="\n"||char==="|"||(char==="&"&&text[i+1]==="&")){
      raw.push(current);current="";if((char==="|"&&text[i+1]==="|")||char==="&")i++;continue;
    }
    current+=char;
  }
  if(quote||escaped)return [[],true];raw.push(current);
  try{return [raw.filter(s=>s.trim()).map(s=>({tokens:shellSplit(s)})).filter(s=>s.tokens.length),false];}catch{return [[],true];}
}
export function expandNestedShellSegments(segments:CommandSegment[],data:Event,depth=0):[CommandSegment[],boolean] {
  if(depth>=4)return [segments,false];const expanded:CommandSegment[]=[];let failed=false;
  for(const segment of segments){
    expanded.push(segment);const inner=shellCommandOperand(segment.tokens,data);if(inner==null)continue;
    const [parsed,error]=commandSegments(inner);if(error){failed=true;continue;}
    const [nested,nestedError]=expandNestedShellSegments(parsed,data,depth+1);failed||=nestedError;expanded.push(...nested);
  }return [expanded,failed];
}
export function skipExecPrefixes(tokens:string[],start:number,cwd:string):[number,string] {
  let index=start;
  for(;;){
    while(index<tokens.length&&/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]))index++;
    if(index>=tokens.length)return [index,cwd];
    const command=basename(tokens[index]);
    if(command==="nohup"){index++;continue;}
    if(command==="env"){
      index++;
      while(index<tokens.length){
        const t=tokens[index];
        if(/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)||["-","-i","--ignore-environment","-0","--null"].includes(t)){index++;continue;}
        if(["-u","--unset","-S","--split-string"].includes(t)&&index+1<tokens.length){index+=2;continue;}
        if(["-C","--chdir"].includes(t)&&index+1<tokens.length){cwd=resolveEventPath(tokens[index+1],cwd);index+=2;continue;}
        if(t.startsWith("--chdir=")){cwd=resolveEventPath(t.slice(8),cwd);index++;continue;}
        if(t.startsWith("-")){index++;continue;}break;
      }continue;
    }
    const operandOptions:Record<string,string[]>={nice:["-n","--adjustment"],time:["-f","-o","--format","--output"],stdbuf:["-e","-i","-o"],timeout:["-k","-s","--kill-after","--signal"]};
    if(command in operandOptions){
      index++;while(index<tokens.length&&tokens[index].startsWith("-"))index+=operandOptions[command].includes(tokens[index])&&index+1<tokens.length?2:1;
      if(command==="timeout"&&index<tokens.length)index++;continue;
    }return [index,cwd];
  }
}
function shellCommandOperand(tokens:string[],data:Event):string|null {
  let [i]=skipExecPrefixes(tokens,0,eventCwd(data));if(i>=tokens.length||!["bash","dash","sh","zsh"].includes(basename(tokens[i])))return null;i++;
  while(i<tokens.length){const t=tokens[i];if(t==="--"){i++;continue;}if(t==="-c"||(t.startsWith("-")&&t.slice(1).includes("c")))return tokens[i+1]??null;if(t.startsWith("-")){i++;continue;}return null;}return null;
}
export function gitCommand(tokens:string[],data:Event):GitCommand|null {
  let [index,cwd]=skipExecPrefixes(tokens,0,eventCwd(data));if(index>=tokens.length||basename(tokens[index])!=="git")return null;
  const head_args:string[]=[];index++;
  while(index<tokens.length){
    const token=tokens[index];
    if(token==="-C"&&index+1<tokens.length){cwd=resolveEventPath(tokens[index+1],cwd);index+=2;continue;}
    if(token.startsWith("-C")&&token.length>2){cwd=resolveEventPath(token.slice(2),cwd);index++;continue;}
    if(["-c","--git-dir","--work-tree"].includes(token)&&index+1<tokens.length){head_args.push(token,tokens[index+1]);index+=2;continue;}
    if(token.startsWith("--git-dir=")||token.startsWith("--work-tree=")||["--no-pager","--bare"].includes(token)){head_args.push(token);index++;continue;}
    if(token.startsWith("-")){index++;continue;}
    return {tokens,subcommand:token,args:tokens.slice(index+1),cwd,head_args};
  }return null;
}
export function argsWithoutMessage(args:string[]):string[] {
  const kept:string[]=[];let skip=false;
  for(const t of args){
    if(skip){skip=false;continue;}if(MESSAGE_OPTIONS.has(t)){skip=true;continue;}
    if(t.startsWith("--message=")||t.startsWith("--file="))continue;
    if(t.startsWith("-")&&!t.startsWith("--")&&/[mF]/.test(t.slice(1))){skip=/[mF]$/.test(t);continue;}
    kept.push(t);
  }return kept;
}
function forbiddenForcePush(args:string[]){if(args.some(a=>a.startsWith("+")))return true;if(args.some(a=>a==="--force-with-lease"||a.startsWith("--force-with-lease=")))return false;return args.some(a=>a==="--force"||a==="-f");}
function ownedMatch(path:string){return OWNED.find(p=>path.replace(/\\/g,"/").endsWith(p))||null;}
function ownedTokenMatch(token:string){const candidates=[token,token.replace(/^[<>]+/,"")];if(token.includes("="))candidates.push(token.slice(token.indexOf("=")+1).replace(/^[<>]+/,""));return candidates.map(c=>ownedMatch(c.trim().replace(/[,:)]+$/,""))).find(Boolean)||null;}
function isReadOnly(s:CommandSegment,d:Event){return READ_ONLY.has(basename(s.tokens[0]))||["diff","log","show","status"].includes(gitCommand(s.tokens,d)?.subcommand||"");}
function broadAdd(git:GitCommand){
  return argsWithoutMessage(git.args).some(a=>{
    if(a==="--")return false;if([".","-A","--all","-u","--update"].includes(a))return true;if(a.startsWith("-"))return false;
    if(a.endsWith("/"))return true;if(/[*?\[]/.test(a))return false;try{return statSync(resolveEventPath(a,git.cwd)).isDirectory();}catch{return false;}
  });
}
function commitUsesAll(args:string[]){let skip=false;for(const a of args){if(skip){skip=false;continue;}if(a==="--")break;if(MESSAGE_OPTIONS.has(a)){skip=true;continue;}if(a.startsWith("--message=")||a.startsWith("--file="))continue;if(a==="-a"||a==="--all"||(a.startsWith("-")&&!a.startsWith("--")&&a.slice(1).includes("a")))return true;if(a.startsWith("-")&&!a.startsWith("--")&&/[mF]/.test(a.slice(1)))skip=/[mF]$/.test(a);}return false;}
async function headIsPublished(git:GitCommand){try{const r=await execute(["git",...git.head_args,"branch","-r","--contains","HEAD"],{cwd:git.cwd,timeout:3000});return r.returncode===0&&!!r.stdout.trim();}catch{return false;}}
