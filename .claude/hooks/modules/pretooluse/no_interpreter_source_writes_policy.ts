import {basename,extname} from "node:path";
import {HookResult} from "../../orchestrator/result.ts";
import {ROOT,eventCwd,resolveEventPath,rawFilePaths,inside,display,type Event} from "../../lib/runtime.ts";
import {WRITE_TOOLS,SHELL_TOOLS,commandText,commandSegments,expandNestedShellSegments,skipExecPrefixes} from "./fleet_protocol_policy.ts";
export const MODULE_ORDER=26, MODULE_NAME="no_interpreter_source_writes_policy";
const sourcePattern=()=>/[~./A-Za-z0-9_-][~./A-Za-z0-9_-]*(?:\.kt|\.kts|\.py|\.ts|\.yaml|\.api)/g;
const interpreter=/(?:\bpython3?\b|\bsh\b|\bbash\b|\bdash\b|\bzsh\b|\bperl\b|\bruby\b|\bbun\b|\bnode\b).*(?:<<|-c\b|-e\b|--eval\b)/s;
const writeMarker=/open\s*\([^)]*['"]w['"]|write_text\s*\(|\.write\s*\(|\bos\.rename\b|\bshutil\.(?:copy|move)\b|(?:^|[\s;])tee\b|(?:^|[\s;])(?:sed|perl)\b[^\n;]*\s-i|>/s;
const isApi=(p:string)=>inside(p,ROOT+"/api")&&p!==ROOT+"/api"&&p.endsWith(".api");
const isSource=(p:string)=>[".kt",".kts"].includes(extname(p).toLowerCase())||(inside(p,ROOT+"/.claude/hooks/rules")?extname(p).toLowerCase()===".yaml":inside(p,ROOT+"/.claude/hooks")&&[".py",".ts"].includes(extname(p).toLowerCase()));
const guarded=(p:string,cwd:string)=>resolveEventPath(p.trim().replace(/^[<>(),;]+|[<>(),;]+$/g,""),cwd);
const rawTargets=(s:string,cwd:string)=>[...s.matchAll(sourcePattern())].map(m=>guarded(m[0],cwd)).filter(p=>isSource(p)||isApi(p));
export const applies=(d:Event)=>SHELL_TOOLS.has(d.tool_name)?!!commandText(d.tool_input||{}):WRITE_TOOLS.has(d.tool_name)&&rawFilePaths(d.tool_input).some(p=>isApi(resolveEventPath(p,eventCwd(d))));
export function run(d:Event){
  const cwd=eventCwd(d);
  if(WRITE_TOOLS.has(d.tool_name)){const target=rawFilePaths(d.tool_input).map(p=>resolveEventPath(p,cwd)).find(isApi);return target?blockApi(target):null;}
  const command=commandText(d.tool_input||{});if(!command)return null;
  if(interpreter.test(command)&&writeMarker.test(command)&&rawTargets(command,cwd).length)return blockSource("inline interpreter or shell heredoc");
  let [segments,failed]=commandSegments(command);
  if(failed)return rawTargets(command,cwd).length?blockSource("unparseable shell write"):null;
  [segments,failed]=expandNestedShellSegments(segments,d);
  if(failed&&rawTargets(command,cwd).length)return blockSource("unparseable nested shell write");
  for(const {tokens} of segments){
    const name=basename(tokens[0]||"");
    if(["gradle","gradlew"].includes(name)&&tokens.slice(1).some(t=>t==="updateKotlinAbi"||t.endsWith(":updateKotlinAbi")))continue;
    if(["ast-grep","sg"].includes(name)&&["run","scan"].includes(tokens[1])&&(tokens.includes("--rewrite")||tokens.includes("--update-all")))continue;
    const api=firstTarget(tokens,cwd,true);if(api)return blockApi(api);
    if(firstTarget(tokens,cwd,false))return blockSource(name==="tee"?"tee":["sed","perl"].includes(name)?"in-place stream editor":"shell redirection");
  }return null;
}
function firstTarget(tokens:string[],cwd:string,api:boolean){
  const [i,effective]=skipExecPrefixes(tokens,0,cwd), active=tokens.slice(i);if(!active.length)return null;
  const raw:string[]=[];const ops=new Set([">",">>",">|","1>","1>>","&>","&>>"]);
  for(let j=0;j<active.length;j++){const t=active[j];if(ops.has(t)&&j+1<active.length){raw.push(active[++j]);continue;}for(const prefix of [">>",">|",">","1>>","1>","&>>","&>"])if(t.startsWith(prefix)&&t.length>prefix.length){raw.push(t.slice(prefix.length));break;}}
  const name=basename(active[0]);
  if(name==="tee")for(let j=1;j<active.length;j++){if(active[j]==="--"){raw.push(...active.slice(j+1));break;}if(!active[j].startsWith("-"))raw.push(active[j]);}
  if(["sed","perl"].includes(name)&&active.slice(1).some(t=>t.startsWith("-i")||t==="--in-place"||t.startsWith("--in-place=")))
    raw.push(...active.slice(1).filter(t=>!t.startsWith("-")&&sourcePattern().test(t)));
  return raw.map(p=>guarded(p,effective)).find(api?isApi:isSource)||null;
}
const blockSource=(shape:string)=>new HookResult("block",`SOURCE WRITE POLICY: Bash-routed source writes are blocked.\nDetected ${shape} targeting Kotlin or hook source. Use Edit/Write so edit-time guards see the content, or use \`ast-grep run --rewrite\` / \`ast-grep scan --update-all\` for deterministic structural rewrites.`,MODULE_NAME);
const blockApi=(p:string)=>new HookResult("block",`ABI DUMP POLICY: \`${display(p)}\` is generated trust output.\nDo not hand-edit API dumps or write them through shell redirection. Regenerate them with \`./gradlew updateKotlinAbi\`.`,MODULE_NAME);
