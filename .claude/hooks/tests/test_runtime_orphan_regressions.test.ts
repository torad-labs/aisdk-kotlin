import {test,expect} from "bun:test";
import {ROOT,tempDir,put,remove,execute,cleanEnv} from "./helpers.ts";
import {option,positionals} from "../lib/runtime.ts";
import {candidatePaths,check,readAllowlist} from "../rules/detect-orphan-gates.ts";

const ruleCLI=(script:string,args:string[],cwd:string)=>execute([process.execPath,ROOT+"/.claude/hooks/rules/"+script+".ts",...args],{cwd,env:cleanEnv(),timeout:10000});

test("valued options preserve equals-form paths, last occurrence, empty values and missing-value failures",()=>{
  expect(option(["--root=first","--root","last"],"--root","fallback")).toBe("last");
  expect(option(["--root","first","--root=last"],"--root","fallback")).toBe("last");
  expect(option(["--allowlist=/tmp/allow=list.json"],"--allowlist")).toBe("/tmp/allow=list.json");
  expect(option(["--root="],"--root","fallback")).toBe("");
  expect(option(["--root","-"],"--root")).toBe("-");
  expect(option(["--root","-1"],"--root")).toBe("-1");
  expect(option(["--","--root=ignored"],"--root","fallback")).toBe("fallback");
  expect(option(["--rooted=other"],"--root","fallback")).toBe("fallback");
  expect(()=>option(["--root"],"--root","fallback")).toThrow("requires a value");
  expect(()=>option(["--root","--check"],"--root","fallback")).toThrow("requires a value");
  expect(positionals(["--budget=/tmp/budget.json","src","--check"],["--budget"])).toEqual(["src"]);
});

test("measurement equals-form root inspects the violating tree rather than its empty working directory",async()=>{
  const tmp=tempDir();try{
    const empty=tmp+"/empty",tree=tmp+"/violation";put(empty+"/placeholder.txt","");
    put(tree+"/docs/latency.md","Latency is 12ms.\n");
    const allow=put(tmp+"/custom-allowlist.json",JSON.stringify({entries:[]}));
    for(const args of [["--root",tree,"--allowlist",allow,"--check"],["--root="+tree,"--allowlist="+allow,"--check"]]){
      const result=await ruleCLI("detect-restated-measurements",args,empty);
      expect(result.returncode,result.stdout+result.stderr).toBe(1);
      expect(result.stdout).toContain("docs/latency.md:1: 12ms");
    }
    put(allow,JSON.stringify({entries:[{path:"docs/latency.md",literal:"12ms",lineContains:"Latency is 12ms.",reason:"Existing reviewed literal"}]}));
    const allowed=await ruleCLI("detect-restated-measurements",["--root="+tree,"--allowlist="+allow,"--check"],empty);
    expect(allowed.returncode,allowed.stdout+allowed.stderr).toBe(0);
    expect(allowed.stdout).toContain("0 warning(s), 1 allowlisted");
    const missing=await ruleCLI("detect-restated-measurements",["--root","--check"],empty);
    expect(missing.returncode).not.toBe(0);
  }finally{remove(tmp);}
});

test("native readiness and smoke candidates remain visible when the extensionless originals are absent",async()=>{
  const tmp=tempDir();try{
    const tree=tmp+"/violation",empty=tmp+"/empty";put(empty+"/placeholder.txt","");
    const candidates=["tools/beta-readiness-check.ts","tools/check-native.ts","tools/run-native-smoke.ts"];
    for(const name of candidates)put(tree+"/"+name,"export {};\n");
    const allow=put(tmp+"/custom-allowlist.json",JSON.stringify({entries:[]}));
    expect(candidatePaths(tree)).toEqual(candidates);
    expect(check(tree,new Map()).orphaned).toEqual(candidates);
    for(const args of [["--root",tree,"--allowlist",allow],["--root="+tree,"--allowlist="+allow]]){
      const result=await ruleCLI("detect-orphan-gates",args,empty);
      expect(result.returncode,result.stdout+result.stderr).toBe(1);
      expect(result.stdout).toContain("3 unwired gate script(s)");
      for(const name of candidates)expect(result.stdout).toContain(name);
    }
    put(tree+"/.claude/hooks/rules/ci-gate.sh","bun tools/beta-readiness-check.ts\nbun tools/run-native-smoke.ts\n");
    put(allow,JSON.stringify({entries:[{path:"tools/check-native.ts",reason:"Existing indirect native delegate"}]}));
    const approved=await ruleCLI("detect-orphan-gates",["--root="+tree,"--allowlist="+allow],empty);
    expect(approved.returncode,approved.stdout+approved.stderr).toBe(0);
    put(tree+"/tools/another-check.ts","export {};\n");
    const additional=await ruleCLI("detect-orphan-gates",["--root="+tree,"--allowlist="+allow],empty);
    expect(additional.returncode).toBe(1);expect(additional.stdout).toContain("tools/another-check.ts");
  }finally{remove(tmp);}
});

test("the existing indirect detekt approval covers only its original and exact native counterpart",()=>{
  const [allow,error]=readAllowlist(ROOT+"/.claude/hooks/rules/orphan-gate-allowlist.json");
  expect(error).toBeNull();
  const native="tools/check-detekt-baseline-budget.ts",original="tools/check-detekt-baseline-budget";
  expect(allow!.has(native)).toBe(true);expect(allow!.has(original)).toBe(true);
  const tmp=tempDir();try{
    for(const path of [native,original,"tools/check-detekt-baseline-budget-unapproved.ts"])put(tmp+"/"+path,"export {};\n");
    const result=check(tmp,allow!);
    expect(result.allowed).toContain(native);expect(result.allowed).toContain(original);
    expect(result.orphaned).toEqual(["tools/check-detekt-baseline-budget-unapproved.ts"]);
  }finally{remove(tmp);}
});

test("public ABI budget equals-form options use the caller's strict budget",async()=>{
  const tmp=tempDir();try{
    const source=tmp+"/source",empty=tmp+"/empty";put(empty+"/placeholder.txt","");
    put(source+"/Public.kt","package x\npublic data class PublicValue(public val x: Int)\n");
    const budget=put(tmp+"/strict-budget.json",JSON.stringify({publicDataClassesCommonMain:0,trackedPublicDataClassesCommonMain:[]}));
    const result=await ruleCLI("detect-public-data-class-budget",[source,"--budget="+budget,"--rule="+ROOT+"/.claude/hooks/rules/public-abi-data-class.yaml","--check"],empty);
    expect(result.returncode,result.stdout+result.stderr).toBe(1);
    expect(result.stdout).toContain("PUBLIC DATA-CLASS BUDGET EXCEEDED: 1");
    expect(result.stdout).toContain("budget is 0");
  }finally{remove(tmp);}
});
