import {test,expect} from "bun:test";
import {run} from "../modules/pretooluse/kotlin_antipattern_policy.ts";
import {tempDir,put,remove} from "./helpers.ts";
test("a malformed sibling rule cannot disable valid Kotlin rules",async()=>{
  const dir=tempDir();try{
    put(dir+"/rules/broken.yaml","id: broken\nlanguage: kotlin\nrule: {kind: [");
    put(dir+"/rules/valid.yaml","id: valid\nlanguage: kotlin\nseverity: error\nrule:\n  pattern: BadName()\n");
    const result=await run({tool_name:"Write",tool_input:{file_path:dir+"/Sample.kt",content:"val x = BadName()\n"}},{rulesRoot:dir,registry:dir+"/registry.json"});
    expect(result?.kind).toBe("block");expect(result?.payload).toContain("[valid]");
  }finally{remove(dir);}
});
test("valid rule IDs that name JavaScript prototype keys retain error severity",async()=>{
  const dir=tempDir();try{
    put(dir+"/rules/__proto__.yaml","id: __proto__\nlanguage: kotlin\nseverity: error\nrule:\n  pattern: BadName()\n");
    const result=await run({tool_name:"Write",tool_input:{file_path:dir+"/Sample.kt",content:"val x = BadName()\n"}},{rulesRoot:dir,registry:dir+"/registry.json"});
    expect(result?.kind).toBe("block");expect(result?.payload).toContain("[__proto__]");
  }finally{remove(dir);}
});
