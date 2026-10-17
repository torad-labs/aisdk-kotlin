import {existsSync} from "node:fs";
import {extname} from "node:path";
import {HookResult} from "../../orchestrator/result.ts";
import {rawFilePaths,eventCwd,resolveEventPath,display,stem,type Event} from "../../lib/runtime.ts";
import {WRITE_TOOLS} from "./fleet_protocol_policy.ts";
export const MODULE_ORDER=25, MODULE_NAME="no_versioned_filename_policy";
// TypeScript is now hook source, and gets the same protection as its Python predecessor.
const extensions=new Set([".kt",".kts",".py",".ts",".yaml",".md"]);
const paths=(d:Event)=>rawFilePaths(d.tool_input).map(p=>resolveEventPath(p,eventCwd(d))).filter(p=>extensions.has(extname(p).toLowerCase()));
export const applies=(d:Event)=>WRITE_TOOLS.has(d.tool_name)&&paths(d).length>0;
export function run(d:Event){
  for(const target of paths(d)){
    if(existsSync(target))continue;
    const suffix=stem(target).match(/_(?:v\p{Decimal_Number}+|new|final|old|backup|copy)$/iu)?.[0];if(!suffix)continue;
    if(extname(target).toLowerCase()===".md")return new HookResult("warn",`${MODULE_NAME}: creating \`${display(target)}\` uses the parallel-copy suffix \`${suffix}\`. Prefer editing or renaming the canonical file in place.`,MODULE_NAME);
    return new HookResult("block",`FILENAME POLICY: do not create \`${display(target)}\`.\nThe stem ends in \`${suffix}\`, which signals a parallel copy rather than a canonical replacement. Edit or rename the existing file in place.`,MODULE_NAME);
  }return null;
}
