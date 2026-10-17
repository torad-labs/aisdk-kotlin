import {existsSync} from "node:fs";
import {HookResult} from "../../orchestrator/result.ts";
import {ROOT,rawFilePaths,eventCwd,resolveEventPath,display,type Event} from "../../lib/runtime.ts";
import {WRITE_TOOLS} from "./fleet_protocol_policy.ts";
export const MODULE_ORDER=24, MODULE_NAME="ledger_cli_only_policy";
const paths=(data:Event)=>rawFilePaths(data.tool_input).map(p=>resolveEventPath(p,eventCwd(data))).filter(p=>p===ROOT+"/dev/measurements.toml");
export const applies=(data:Event)=>WRITE_TOOLS.has(data.tool_name)&&paths(data).length>0;
export function run(data:Event){
  const target=paths(data)[0];if(!target)return null;
  if(process.env.AISDK_LEDGER_RAW_OK)return new HookResult("warn",`${MODULE_NAME}: AISDK_LEDGER_RAW_OK override allowed a raw ledger write to \`${display(target)}\`. This override is operator-only; normal work must use the ledger CLI.`,MODULE_NAME);
  if(data.tool_name==="Write"&&!existsSync(target))return null;
  return new HookResult("block",`LEDGER POLICY: raw tool writes to \`${display(target)}\` are blocked.\nUse the ledger CLI through Bash so updates keep the flock, TOML validation, and append-only measurement history:\n  python3 dev/measurements_ledger.py <command> ...\nOperator-only emergency override: AISDK_LEDGER_RAW_OK=1.`,MODULE_NAME);
}
