import {test,expect} from "bun:test";
import {ROOT,ADAPTER,TARGET,cli,adapter,blocked} from "../../../.claude/hooks/tests/helpers.ts";
test("active local adapter replacement rejects invalid input and unsupported lifecycles",async()=>{
  for(const [life,input,reason] of [["pretooluse","{not-json","invalid JSON input"],["pretooluse","[]","non-object JSON event"],["posttooluse","{}","posttooluse"]]){
    const r=await cli(ADAPTER,[life,TARGET],input);expect(blocked(r)).toBe(true);expect(r.stdout).toContain(reason);
  }
});
test("both patch tool spellings enforce Kotlin rules while safe patches pass",async()=>{
  const patch=(content:string)=>`*** Begin Patch\n*** Add File: src/commonMain/kotlin/ai/torad/aisdk/CodexHookSmoke.kt\n+package ai.torad.aisdk\n+\n+${content}\n*** End Patch\n`;
  for(const tool of ["apply_patch","functions.apply_patch"]){
    const r=await adapter(patch("internal object CodexHookSmoke { fun value(x: String?) = x!! }"),tool);
    expect(blocked(r)).toBe(true);expect(r.stdout).toContain("no-not-null-assertion");
  }
  expect((await adapter(patch('internal object CodexHookSmoke { fun value(x: String?): String = x ?: "" }'))).stdout).toBe("");
});
test("active adapter wiring stays repo-local before and after main's settings cutover",async()=>{
  const config=await Bun.file(ROOT+"/.codex/hooks.json").json();
  const command=config.hooks.PreToolUse[0].hooks[0].command;
  expect(command).toMatch(/\$root\/\.codex\/hooks\/claude_compat\.(?:py|ts)/);
  expect(command).toMatch(/\$root\/\.claude\/hooks\/orchestrator\/pretooluse\.(?:py|ts)/);
  expect(command).not.toContain("$HOME/.codex");expect(command).not.toContain("$HOME/.claude");
});
