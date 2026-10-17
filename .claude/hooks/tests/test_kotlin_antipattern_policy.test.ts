import {test,expect} from "bun:test";
import {writeFileSync} from "node:fs";
import {run,ruleFiles,changes,rulesForPath,identity} from "../modules/pretooluse/kotlin_antipattern_policy.ts";
import {ROOT,hook,blocked,tempDir,put,remove,cli,VALIDATOR} from "./helpers.ts";
const P="package x\n\n",S="/** @since 0.3.0-beta01 */\n";
test("all original Kotlin block, warning and compliant idioms retain their verdict",async()=>{
  const blocks:Record<string,string>={
    "camelCase top-level function":P+"public fun generateText(): Unit = Unit\n",
    "internal camelCase top-level function":P+"internal fun helper(): Int = 1\n",
    "camelCase extension":P+"public fun String.titleCase(): String = this\n",
    "nullable prompt/messages bag":P+'public class C {\n    fun chk(p: String?, m: List<Int>) {\n        require(p != null || m.isNotEmpty()) { "x" }\n    }\n}\n',
    "throw-in-stream-error":P+"public class C {\n    public suspend fun error(t: Throwable) {\n        throw t\n    }\n}\n",
    "secondary constructor":P+"public class C(val a: Int) {\n    constructor(b: String) : this(b.length)\n}\n",
    "public var":P+"public class C {\n    var loading: Boolean = false\n}\n",
    "top-level var":P+"var counter: Int = 0\n",
    "mutable companion":P+"public class C {\n    public companion object {\n        var cache: Int = 0\n    }\n}\n",
    "lateinit":P+"public class C {\n    lateinit var late: String\n}\n",
    "sealed interface bodied":P+"public sealed interface Shape {\n    public val x: Int\n}\n",
    "sealed interface bodyless":P+"public sealed interface Marker\n",
    "not-null assertion":P+"public class C {\n    fun f(s: String?): String = s!!\n}\n",
    "deferred wiring":P+"public class C {\n    // The accumulated steps. Loop-side population is staged in as a follow-up.\n    val priorSteps: List<Int> = emptyList()\n}\n"
  };
  const warns:Record<string,string>={
    "String typealias":P+"public typealias FooId = String\n",
    "JsonNull sentinel":P+"public class C {\n    fun f(i: JsonElement?): JsonElement = i ?: JsonNull\n}\n",
    "empty string sentinel":P+'public class C {\n    fun f(s: String?): String = s ?: ""\n}\n',
    "providerOptions cast":P+'public class C {\n    fun f(providerOptions: Map<String, JsonElement>) = providerOptions["k"] as? JsonObject\n}\n'
  };
  const passes:Record<string,string>={
    "PascalCase factory":P+S+"public fun TextGenerator(model: String): String = model\n",
    "public member":P+S+"public class C {\n"+S+"    public fun m(): Int = 1\n}\n",
    "private member":P+S+"public class C {\n    private fun m(): Int = 1\n}\n",
    "member extension":P+S+"public class C {\n"+S+"    public fun String.ext(): String = this\n}\n",
    "private var":P+S+"public class C {\n    private var secret: Int = 0\n}\n",
    "val property":P+S+'public class C {\n'+S+'    val identity: String = "x"\n}\n',
    "non-sealed interface":P+S+"public interface Transport {\n"+S+"    public fun send(): Int\n}\n",
    "sealed class":P+S+"public sealed class Outcome\n"
  };
  const tmp=tempDir();try{
    for(const [matrix,kind] of [[blocks,"block"],[warns,"warn"],[passes,undefined]] as const)
      for(const [name,content] of Object.entries(matrix)){const r=await run({tool_name:"Write",tool_input:{file_path:tmp+"/Sample.kt",content}});expect(r?.kind,name+"\n"+r?.payload).toBe(kind);}
  }finally{remove(tmp);}
});
test("incremental full-file edits grandfather old identities but catch added declarations and duplicate occurrences",async()=>{
  const tmp=tempDir();try{
    const p=put(tmp+"/Sample.kt",P+'public class C {\n    fun chk(p: String?, m: List<Int>) {\n        require(p != null || m.isNotEmpty()) { "x" }\n        val y = 1\n    }\n}\n');
    expect(await run({tool_name:"Edit",tool_input:{file_path:p,old_string:"val y = 1",new_string:"val y = 2"}})).toBeNull();
    const legacy=P+"internal fun helper(): Int {\n    return 1\n}\n";writeFileSync(p,legacy);
    expect(await run({tool_name:"Edit",tool_input:{file_path:p,old_string:"return 1",new_string:"return 2"}})).toBeNull();
    expect((await run({tool_name:"Edit",tool_input:{file_path:p,old_string:legacy,new_string:legacy+"\ninternal fun helper2(): Int = 9\n"}}))?.kind).toBe("block");
    expect((await run({tool_name:"Write",tool_input:{file_path:p,content:legacy+legacy.slice(P.length)}}))?.kind).toBe("block");
    writeFileSync(p,legacy.replace(/\n/g,"\r\n"));
    expect(changes({file_path:p,old_string:"return 1",new_string:"return $&"})).toEqual([{file_path:p,old_text:legacy,new_text:legacy.replace("return 1",()=>"return $&")}]);
    expect(changes({file_path:p,edits:[{old_string:"missing",new_string:"new"}]})).toEqual([{file_path:p,old_text:"missing",new_text:"new"}]);
  }finally{remove(tmp);}
});
test("consumer, JVM and test source-set scopes match the existing gate",async()=>{
  const provider="package ai.torad.aisdk\n\nimport ai.torad.aisdk.providers.OpenAIProvider\n\ninternal class Foo\n";
  for(const p of ["samples/jvm-chat-cli/src/main/kotlin/Main.kt","smoke-tests/x/Main.kt"])
    expect((await run({tool_name:"Write",tool_input:{file_path:ROOT+"/"+p,content:"public fun generateText(): Unit = Unit"}}))?.kind).not.toBe("block");
  for(const set of ["commonTest","jvmTest","androidUnitTest","androidInstrumentedTest"]){
    expect((await run({tool_name:"Write",tool_input:{file_path:ROOT+"/src/"+set+"/kotlin/ScopeSample.kt",content:provider}}))?.kind).not.toBe("block");
  }
  expect((await run({tool_name:"Write",tool_input:{file_path:ROOT+"/src/commonMain/kotlin/ScopeSample.kt",content:provider}}))?.kind).toBe("block");
  const rules=ruleFiles();
  expect(rulesForPath(rules,"/src/jvmMain/X.kt").some(p=>p.endsWith("/no-java-import.yaml"))).toBe(false);
  expect(rulesForPath(rules,"/src/commonTest/X.kt").every(p=>p.endsWith("/no-camelcase-top-level-function.yaml"))).toBe(true);
});
test("real CLI Kotlin integration emits a block and permits a PascalCase factory",async()=>{
  const tmp=tempDir();try{
    expect(blocked(await hook({tool_name:"Write",tool_input:{file_path:tmp+"/Sample.kt",content:P+"public fun generateText(): Unit = Unit\n"}}))).toBe(true);
    expect(blocked(await hook({tool_name:"Write",tool_input:{file_path:tmp+"/Sample.kt",content:P+S+"public fun TextGenerator(model: String): String = model\n"}}))).toBe(false);
    const r=await run({tool_name:"Write",tool_input:{file_path:tmp+"/Sample.kt",content:""}},{binary:null});expect(r?.kind).toBe("block");expect(r?.payload).toContain("ast-grep is required");
    expect((await run({tool_name:"Write",tool_input:{}},{rulesRoot:tmp+"/missing"}))?.kind).toBe("block");
  }finally{remove(tmp);}
});
const fixRule="id: test-replace-bad-name\nlanguage: kotlin\nseverity: error\nrule:\n  pattern: BadName()\nfix: GoodName()\n";
export const fixEntry={id:"test-replace-bad-name",severity:"error",yaml:fixRule,badExample:"val x = BadName()",goodExample:"val x = GoodName()",fixExamples:[{input:"val x = BadName()",output:"val x = GoodName()"}]};
test("autofix apply requires review, is idempotent and edit-time fallback supplies corrected content without mutating target",async()=>{
  const tmp=tempDir();try{
    const base=tmp+"/ast-grep";put(base+"/rules/test-replace-bad-name.yaml",fixRule);put(base+"/registry.json",JSON.stringify([{id:fixEntry.id}]));
    const sample=put(tmp+"/src/Sample.kt",P+"val x = BadName()\n");
    const first=await cli(VALIDATOR,["--apply-autofix",base+"/registry.json",tmp+"/src"]);expect(first.returncode).toBe(1);expect(first.stdout).toContain("fixed 1 site(s)");expect(await Bun.file(sample).text()).toContain("GoodName()");
    expect((await cli(VALIDATOR,["--apply-autofix",base+"/registry.json",tmp+"/src"])).returncode).toBe(0);
    const r=await run({tool_name:"Write",tool_input:{file_path:sample,content:P+"val x = BadName()\n"}},{rulesRoot:base,registry:base+"/registry.json"});
    expect(r?.kind).toBe("block");expect(r?.payload).toContain("AUTOFIX AVAILABLE");expect(r?.payload).toContain("GoodName()");expect(await Bun.file(sample).text()).toBe(P+"val x = GoodName()\n");
    put(base+"/registry.json","{broken");expect((await run({tool_name:"Write",tool_input:{file_path:sample,content:""}},{rulesRoot:base,registry:base+"/registry.json"}))?.kind).toBe("block");
  }finally{remove(tmp);}
});
