import {test,expect} from "bun:test";
import {readFileSync} from "node:fs";
import {ROOT,cli,tempDir,put,remove,execute,cleanEnv} from "./helpers.ts";
import {main as styleMain,count,RuleDidNotRun} from "../rules/check-style-rule-counts.ts";
import {offendingSites,siteKey} from "../rules/detect-provider-asset-credential-leak.ts";
import {readAllowlist as orphanAllowlist,candidatePaths} from "../rules/detect-orphan-gates.ts";
import {readAllowlist as measurementAllowlist} from "../rules/detect-restated-measurements.ts";
import {astGrepBinary} from "../lib/runtime.ts";
test("all migrated direct gate fixture consumers discriminate compliant and violating input without Python execution",async()=>{
  for(const name of ["nonintegrated-kotlin","tool-identity-regressions","public-data-class-budget","orphan-gates","release-workflow-trust","no-restated-measurements"]){
    const command=readFileSync(ROOT+"/tools/gate-fixtures/"+name+"/cmd.txt","utf8");
    expect(command).not.toContain("python3");expect(command).toContain(".ts");
    for(const kind of ["compliant","violation"]){
      const dir=ROOT+"/tools/gate-fixtures/"+name+"/"+kind;
      const r=await execute(["bash","-lc",command],{cwd:dir,env:{...cleanEnv(),REPO_ROOT:ROOT,FIXTURE_DIR:dir,CASE_KIND:kind,GATE_NAME:name}});
      expect(r.returncode===0,name+"/"+kind+"\n"+r.stdout+r.stderr).toBe(kind==="compliant");
    }
  }
});
test("style rules count real structural hits and reject malformed rules, unbudgeted entries and rising counts",async()=>{
  const tmp=tempDir();try{
    const dir=tmp+"/rules",source=tmp+"/src";
    const rule=put(dir+"/style-probe.yaml","id: style-probe\nlanguage: kotlin\nseverity: warning\nrule:\n  pattern: BadName()\n");
    const sample=put(source+"/Sample.kt","val x = BadName()\n"),budget=put(tmp+"/budget.json",JSON.stringify({schemaVersion:1,maxViolationsByRule:{"style-probe":0}}));
    expect(await count(astGrepBinary(true)!,rule,[source])).toBe(1);
    expect(await styleMain([source],{styleDir:dir,budgetFile:budget})).toBe(1);
    put(budget,JSON.stringify({schemaVersion:1,maxViolationsByRule:{}}));expect(await styleMain([source],{styleDir:dir,budgetFile:budget})).toBe(1);
    put(budget,JSON.stringify({schemaVersion:1,maxViolationsByRule:{"style-probe":2}}));expect(await styleMain([source],{styleDir:dir,budgetFile:budget})).toBe(0);
    expect(JSON.parse(await Bun.file(budget).text()).maxViolationsByRule["style-probe"]).toBe(1);
    put(dir+"/disabled_invalid.yaml","invalid: [");
    expect(await styleMain([source],{styleDir:dir,budgetFile:budget})).toBe(0);
    const protoDir=tmp+"/prototype-rules";
    put(protoDir+"/constructor.yaml","id: constructor\nlanguage: kotlin\nseverity: warning\nrule:\n  pattern: BadName()\n");
    expect(await styleMain([source],{styleDir:protoDir,budgetFile:budget})).toBe(1);
    put(budget,JSON.stringify({schemaVersion:1,maxViolationsByRule:{"style-probe":"not numeric"}}));
    await expect(styleMain([source],{styleDir:dir,budgetFile:budget})).rejects.toThrow("invalid numeric");
    put(rule,"id: malformed\nlanguage: kotlin\nrule: {kind: [");
    await expect(count(astGrepBinary(true)!,rule,[source])).rejects.toBeInstanceOf(RuleDidNotRun);
    expect(await styleMain([source],{styleDir:dir,budgetFile:budget})).toBe(1);
  }finally{remove(tmp);}
});
test("public ABI budget preserves tracked-symbol and downward-only ratchet checks",async()=>{
  const tmp=tempDir();try{
    const source=tmp+"/src",p=put(source+"/Public.kt","package x\npublic data class PublicValue(public val x: Int)\n"),budget=tmp+"/budget.json",script=ROOT+"/.claude/hooks/rules/detect-public-data-class-budget.ts";
    const args=[source,"--budget",budget];
    expect((await cli(script,[...args,"--update"])).returncode).toBe(0);
    expect((await cli(script,[...args,"--check"])).returncode).toBe(0);
    put(p,"package x\npublic data class PublicValue(public val x: Int)\npublic data class SecondValue(public val x: Int)\n");
    const raised=await cli(script,[...args,"--update"]);expect(raised.returncode).toBe(1);expect(raised.stdout).toContain("refusing to RAISE");
    expect((await cli(script,[...args,"--check"])).returncode).toBe(1);
    put(p,"package x\npublic data class RenamedValue(public val x: Int)\n");
    const renamed=await cli(script,[...args,"--check"]);expect(renamed.returncode).toBe(1);expect(renamed.stdout).toContain("REQUIRE ACKNOWLEDGMENT");
    put(p,"package x\ninternal data class PublicValue(val x: Int)\n");
    const missing=await cli(script,[...args,"--check"]);expect(missing.returncode).toBe(1);expect(missing.stdout).toContain("NO LONGER DETECTED");
    expect((await cli(script,[...args,"--update"])).returncode).toBe(0);
    expect(JSON.parse(await Bun.file(budget).text()).publicDataClassesCommonMain).toBe(0);
    const invalid=JSON.stringify({publicDataClassesCommonMain:"not an integer",trackedPublicDataClassesCommonMain:[]});
    put(budget,invalid);
    expect((await cli(script,[...args,"--check"])).returncode).not.toBe(0);
    expect((await cli(script,[...args,"--update"])).returncode).not.toBe(0);
    expect(await Bun.file(budget).text()).toBe(invalid);
  }finally{remove(tmp);}
});
test("provider download detector preserves same-call windows, site identities and legitimate baseURL transport",()=>{
  const tmp=tempDir();try{
    put(tmp+"/src/commonMain/kotlin/Unsafe.kt","val image = DownloadImage(\n    (pollResult.imageUrl),\n    requestHeaders\n)\n");
    put(tmp+"/src/commonMain/kotlin/Safe.kt","val image = DownloadImage(settings.baseURL, headers)\n");
    const found=offendingSites(tmp);expect(found).toHaveLength(1);expect(found[0][0]).toBe("src/commonMain/kotlin/Unsafe.kt");
    expect(siteKey("a.kt"," DownloadImage(a, headers)  ")).not.toBe(siteKey("a.kt","DownloadImage(b, headers)"));
    expect(siteKey("a.kt"," DownloadImage(a,   headers)  ")).toBe("a.kt::DownloadImage(a, headers)");
  }finally{remove(tmp);}
});
test("allowlists fail closed on invalid shape, empty reasons and duplicate orphan entries",()=>{
  const tmp=tempDir();try{
    const p=put(tmp+"/allow.json","{}");expect(orphanAllowlist(p)[1]).not.toBeNull();expect(measurementAllowlist(p)[1]).not.toBeNull();
    put(p,JSON.stringify({entries:[{path:"a",reason:""}]}));expect(orphanAllowlist(p)[1]).not.toBeNull();
    put(p,JSON.stringify({entries:[{path:"a",reason:"x"},{path:"a",reason:"x"}]}));expect(orphanAllowlist(p)[1]).toContain("duplicate");
    put(p,JSON.stringify({entries:[{path:"a",literal:"1s",lineContains:"value",reason:""}]}));expect(measurementAllowlist(p)[1]).not.toBeNull();
    put(tmp+"/.claude/hooks/rules/detect-unwired.ts","export {};");
    expect(candidatePaths(tmp)).toContain(".claude/hooks/rules/detect-unwired.ts");
  }finally{remove(tmp);}
});
test("Python-language guard fixtures are parsed as inert text and consumer migration rules still validate",async()=>{
  for(const name of ["validate_python_guard_rules","validate_migration_rules"]){
    const r=await cli(ROOT+"/.claude/hooks/rules/"+name+".ts");expect(r.returncode,r.stdout+r.stderr).toBe(0);
  }
});
