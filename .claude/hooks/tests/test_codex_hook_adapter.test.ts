import {test,expect} from "bun:test";
import {ROOT,adapter,blocked,tempDir,put,remove,ADAPTER,TARGET,cli} from "./helpers.ts";
import {syntheticWriteEvents} from "../../../.codex/hooks/claude_compat.ts";
import {resolveRulePath} from "../rules/validate_rules.ts";
const patch=(path:string,hunk:string)=>`*** Begin Patch\n*** Update File: ${path}\n@@\n${hunk}\n*** End Patch\n`;
test("adapter preserves member scope, catches a top-level addition and inspects the second file",async()=>{
  const tmp=tempDir();try{
    const member=put(tmp+"/Member.kt","package x\n\npublic class C {\n    public fun messageCount(): Int = 1\n}\n");
    expect(blocked(await adapter(patch(member," public class C {\n-    public fun messageCount(): Int = 1\n+    public fun messageCount(): Int = 2\n }")))).toBe(false);
    const top=put(tmp+"/TopLevel.kt","package x\n"),normal=put(tmp+"/Normal.txt","old\n");
    const bad=patch(top," package x\n+public fun generateText(): Unit = Unit");
    expect(blocked(await adapter(bad))).toBe(true);
    expect(blocked(await adapter(patch(normal,"-old\n+new")+bad))).toBe(true);
    const entries=JSON.parse(await Bun.file(ROOT+"/.claude/hooks/rules/manifest.json").text()),rule=resolveRulePath(entries.find(e=>e.badExample&&e.goodExample).id)!;
    const first=(await Bun.file(rule).text()).split("\n")[0];
    expect(blocked(await adapter(patch(normal,"-old\n+new")+patch(rule,"-"+first+"\n+id: [")))).toBe(true);
  }finally{remove(tmp);}
});
test("synthetic write events preserve per-file hunks, moves, deletion and add content",()=>{
  const d={tool_name:"functions.apply_patch",fleet_role:"builder",cwd:ROOT,tool_input:{patch:"*** Begin Patch\n*** Update File: first.kt\n@@\n context\n-old\n+new\n@@\n-before\n+after\n*** Move to: moved.kt\n*** Add File: second.kt\n+package x\n+val x = 1\n*** Delete File: third.kt\n*** End Patch\n"}};
  const events=syntheticWriteEvents(d);expect(events.map(e=>e.tool_name)).toEqual(["MultiEdit","Write","Write"]);
  expect(events[0].tool_input.file_path).toBe(ROOT+"/moved.kt");
  expect(events[0].tool_input.edits).toEqual([{file_path:ROOT+"/moved.kt",old_string:"context\nold",new_string:"context\nnew"},{file_path:ROOT+"/moved.kt",old_string:"before",new_string:"after"}]);
  expect(events[1].tool_input.content).toBe("package x\nval x = 1");expect(events[2].tool_input.operation).toBe("delete");
  expect(events.every(e=>e.fleet_role==="builder")).toBe(true);
});
test("adapter stamps builder ownership and routes ledger, filename and ABI rules through synthetic events",async()=>{
  for(const [path,hunk] of [
    ["docs/audit-remediation-backlog.md","-old\n+new"],["dev/measurements.toml","-old\n+new"],
    ["api/torad-aisdk.klib.api","-old\n+new"],["api/jvm/torad-aisdk.api","-old\n+new"]
  ])expect(blocked(await adapter(patch(path,hunk))),path).toBe(true);
  expect(blocked(await adapter("*** Begin Patch\n*** Add File: src/commonMain/kotlin/ai/torad/aisdk/Foo_v2.kt\n+package ai.torad.aisdk\n*** End Patch\n"))).toBe(true);
});
test("adapter target failures block but malformed target stdout remains the original diagnostic-only behavior",async()=>{
  const tmp=tempDir();try{
    const target=put(tmp+"/target.ts",'console.error("diagnostic");process.exitCode=3;');
    const r=await cli(ADAPTER,["pretooluse",target],{tool_name:"Read"});expect(blocked(r)).toBe(true);expect(r.stdout).toContain("nonzero");expect(r.stderr).toContain("diagnostic");
    put(tmp+"/deny.ts",'console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:"deny",permissionDecisionReason:"denied"}}));');
    expect(blocked(await cli(ADAPTER,["pretooluse",tmp+"/deny.ts"],{}))).toBe(true);
    put(tmp+"/malformed.ts",'console.log("not json");');
    const malformed=await cli(ADAPTER,["pretooluse",tmp+"/malformed.ts"],{});expect(malformed.stdout).toBe("");expect(malformed.stderr).toContain("not json");
    expect(blocked(await cli(ADAPTER,["pretooluse",tmp+"/missing.ts"],{}))).toBe(true);
  }finally{remove(tmp);}
});
