import {test,expect} from "bun:test";
import {symlinkSync} from "node:fs";
import {runLifecycle} from "../orchestrator/runner.ts";
import {HookResult} from "../orchestrator/result.ts";
import {tempDir,put,remove,cli,TARGET,ROOT} from "./helpers.ts";
const resultImport=ROOT+"/.claude/hooks/orchestrator/result.ts";
test("local chain orders modules, runs applies first, skips disabled entries and stops at a block",async()=>{
  const dir=tempDir();try{
    put(dir+"/z.ts",`import {HookResult} from ${JSON.stringify(resultImport)};export const MODULE_ORDER=2;export const run=()=>new HookResult("block","second","z");`);
    put(dir+"/a.ts",`import {HookResult} from ${JSON.stringify(resultImport)};export const MODULE_ORDER=1;export const run=()=>new HookResult("warn","first  ","a");`);
    put(dir+"/disabled_break.ts",'throw new Error("disabled");');
    put(dir+"/skip.ts",'export const MODULE_ORDER=0;export const applies=()=>false;export const run=()=>{throw new Error("never");};');
    const r=await runLifecycle("pretooluse",{},dir);expect(JSON.parse(r.stdout).reason).toBe("second");expect(r.stderr).toBe("first\n");
  }finally{remove(dir);}
});
test("local module import, applies, run and non-HookResult errors fail closed",async()=>{
  for(const source of ['throw new Error("import error");','export const applies=()=>{throw new Error("applies error");};export const run=()=>null;','export const run=()=>{throw new Error("run error");};','export const run=()=>({kind:"block",payload:"not a result"});','export const value=1;']){
    const dir=tempDir();try{put(dir+"/broken.ts",source);const r=await runLifecycle("pretooluse",{},dir);expect(JSON.parse(r.stdout).reason).toContain("module error(s): broken");}finally{remove(dir);}
  }
});
test("chain budget fails closed locally but prompt budget quietly stops",async()=>{
  const dir=tempDir();try{put(dir+"/a.ts","export const run=()=>null;");expect(JSON.parse((await runLifecycle("pretooluse",{},dir,-1)).stdout).reason).toContain("time budget");expect((await runLifecycle("userpromptsubmit",{},dir,-1)).stdout).toBe("");}finally{remove(dir);}
});
test("prompt block and warning inject context, pass is ignored and errors remain fail-open",async()=>{
  const dir=tempDir();try{
    put(dir+"/a.ts",`import {HookResult} from ${JSON.stringify(resultImport)};export const MODULE_ORDER=1;export const run=()=>new HookResult("block","context a  ","a");`);
    put(dir+"/b.ts",`import {HookResult} from ${JSON.stringify(resultImport)};export const MODULE_ORDER=2;export const run=()=>new HookResult("warn","context b","b");`);
    put(dir+"/c.ts",'export const run=()=>{throw new Error("prompt error");};');
    const r=await runLifecycle("userpromptsubmit",{},dir),out=JSON.parse(r.stdout);expect(out.decision).toBeUndefined();expect(out.hookSpecificOutput).toEqual({hookEventName:"UserPromptSubmit",additionalContext:"context a\n\ncontext b"});expect(r.stderr).toContain("prompt error");
  }finally{remove(dir);}
});
test("disabled and unrelated dangling entries are filtered before policy loading",async()=>{
  const dir=tempDir();try{
    symlinkSync(dir+"/missing.ts",dir+"/disabled_stale.ts");
    symlinkSync(dir+"/missing.ts",dir+"/__init__.ts");
    symlinkSync(dir+"/missing.txt",dir+"/unrelated.txt");
    put(dir+"/healthy.ts",`import {HookResult} from ${JSON.stringify(resultImport)};export const run=(data)=>data.block?new HookResult("block","healthy policy","healthy"):null;`);
    expect((await runLifecycle("pretooluse",{},dir)).stdout).toBe("");
    const blocked=await runLifecycle("pretooluse",{block:true},dir);
    expect(JSON.parse(blocked.stdout)).toEqual({decision:"block",reason:"healthy policy"});
    expect(blocked.stderr).toBe("");
  }finally{remove(dir);}
});
test("an active dangling module is a fail-closed module error, not an uncaught discovery error",async()=>{
  const dir=tempDir();try{
    symlinkSync(dir+"/missing.ts",dir+"/active.ts");
    put(dir+"/healthy.ts","export const run=()=>null;");
    const result=await runLifecycle("pretooluse",{},dir);
    expect(JSON.parse(result.stdout).reason).toContain("module error(s): active");
    expect(result.stderr).not.toBe("");
  }finally{remove(dir);}
});
test("actual discovery failures stay fail-closed locally and fail-open for prompt submission",async()=>{
  const dir=tempDir();try{
    symlinkSync("loop",dir+"/loop");
    const result=await runLifecycle("pretooluse",{},dir+"/loop");
    expect(JSON.parse(result.stdout)).toEqual({decision:"block",reason:"REPO HOOK POLICY INCOMPLETE\n\nLocal PreToolUse module discovery failed."});
    expect(result.stderr).toContain("ELOOP");
    const prompt=await runLifecycle("userpromptsubmit",{},dir+"/loop");
    expect(prompt.stdout).toBe("");expect(prompt.stderr).toContain("ELOOP");
    expect((await runLifecycle("pretooluse",{},dir+"/absent")).stdout).toBe("");
  }finally{remove(dir);}
});
test("configured replacement CLIs keep malformed-input and empty prompt behavior",async()=>{
  for(const text of ["{invalid","[]","null"])expect((await cli(TARGET,[],text)).stdout).toBe("");
  expect((await cli(ROOT+"/.claude/hooks/orchestrator/userpromptsubmit.ts",[],{})).stdout).toBe("");
});
