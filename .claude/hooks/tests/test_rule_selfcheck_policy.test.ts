import {test,expect} from "bun:test";
import {ROOT,hook,blocked,cli,VALIDATOR,tempDir,put,remove} from "./helpers.ts";
import {resolveRulePath,readRegistry,ruleYamlMatches,validateAutofixRegistry,astGrepBinary,manifestYamlDrift,missingManifestEntries} from "../rules/validate_rules.ts";
import {postEditContent,checkManifest} from "../modules/pretooluse/rule_selfcheck_policy.ts";
const manifest=ROOT+"/.claude/hooks/rules/manifest.json";
const entries=JSON.parse(await Bun.file(manifest).text());
test("faithful rule and manifest rewrites pass while malformed, dangling or neutered gates block",async()=>{
  const covered=entries.find(e=>e.badExample&&e.goodExample),p=resolveRulePath(covered.id)!;
  const text=await Bun.file(p).text(),event=(path:string,content:string)=>({tool_name:"Write",cwd:ROOT,tool_input:{file_path:path,content}});
  expect(blocked(await hook(event(p,text)))).toBe(false);
  expect(blocked(await hook(event(p,"id: broken\nrule: {kind: [")))).toBe(true);
  expect(blocked(await hook(event(p.slice(ROOT.length+1),"id: broken\nrule: {kind: [")))).toBe(true);
  expect(blocked(await hook(event(p,`id: ${covered.id}\nlanguage: kotlin\nseverity: warning\nrule:\n  kind: property_declaration\n  has: { kind: simple_identifier, regex: '^zz_never_matches_zz$' }\n`)))).toBe(true);
  expect(blocked(await hook(event(manifest,JSON.stringify([{id:"rule-that-does-not-exist",yaml:"x"}]))))).toBe(true);
  expect(blocked(await hook(event(manifest,await Bun.file(manifest).text())))).toBe(false);
  expect(checkManifest("{}")?.kind).toBe("block");expect(checkManifest("{broken")?.kind).toBe("block");
  const altered=text+"\n# meaningful manifest drift\n";
  const warned=await hook(event(p,altered));expect(blocked(warned)).toBe(false);expect(warned.stderr).toContain("stale copy");
});
test("post-edit reconstruction preserves newlines, literal replacement text, replace_all and per-file MultiEdit scoping",()=>{
  const tmp=tempDir();try{
    const p=put(tmp+"/rule.yaml","a: old\r\na: old\r\n");
    expect(postEditContent({tool_name:"Edit",tool_input:{old_string:"old",new_string:"$&",replace_all:true}},p)).toBe("a: $&\na: $&\n");
    expect(postEditContent({tool_name:"MultiEdit",tool_input:{edits:[{file_path:p,old_string:"old",new_string:"new"},{file_path:tmp+"/other.yaml",old_string:"new",new_string:"no"}]}},p)).toBe("a: new\na: old\n");
    expect(postEditContent({tool_name:"Edit",tool_input:{old_string:"missing",new_string:"x"}},p)).toBeNull();
    expect(ruleYamlMatches("id: x  \n\n","id: x\n")).toBe(true);
  }finally{remove(tmp);}
});
test("scaffolds default to no fix and requested fix stubs fail loudly until filled",async()=>{
  const noFix=entries.find(e=>typeof e.yaml==="string"&&!/^\s*fix\s*:/m.test(e.yaml));
  const plain=await cli(VALIDATOR,["--new",noFix.id]),fixed=await cli(VALIDATOR,["--new",noFix.id,"--fix"]);
  expect(plain.returncode).toBe(0);expect(fixed.returncode).toBe(0);
  const p=JSON.parse(plain.stdout),f=JSON.parse(fixed.stdout);
  expect(p.fixExamples).toBeUndefined();expect(p.yaml).not.toContain("\nfix:");
  expect(f.yaml).toContain("TODO: replace with an ast-grep fix template");
  expect(f.fixExamples).toEqual([{input:"TODO: replace with code BEFORE applying this fix",output:"TODO: replace with code AFTER applying this fix"}]);
  const tmp=tempDir();try{
    const path=put(tmp+"/registry.json",JSON.stringify([{id:noFix.id}]));
    const amended=entries.map(e=>e.id===noFix.id?{...e,yaml:f.yaml,fixExamples:f.fixExamples}:e);
    const failures=await validateAutofixRegistry(astGrepBinary()!,amended,path);
    expect(failures.some(([,s])=>s==="fixExamples[1] needs examples")).toBe(true);
    for(const value of [{autofix:{}},["x","x"],[""],[{}]]){
      put(path,JSON.stringify(value));expect(readRegistry(path)[1]).not.toBeNull();
    }
  }finally{remove(tmp);}
});
test("canonical LAW parse, semantic and real autofix registry gates pass",async()=>{
  expect((await cli(VALIDATOR)).returncode).toBe(0);
  const result=await cli(VALIDATOR,["--manifest",manifest,"--autofix-registry",ROOT+"/.rules/kotlin/ast-grep/registry.json"]);
  expect(result.returncode,result.stdout+result.stderr).toBe(0);
});
test("missing LAW coverage, flipped hunk handling, malformed manifests and broken fix fixtures fail",async()=>{
  const lawId=entries.find(e=>resolveRulePath(e.id)?.includes("/rules/"))!.id,tmp=tempDir();
  try{
    const p=put(tmp+"/manifest.json",JSON.stringify(entries.filter(e=>e.id!==lawId)));
    const missing=await cli(VALIDATOR,["--manifest",p]);expect(missing.returncode).toBe(1);expect(missing.stdout).toContain("missing manifest entry");
    const example={id:"hunk-probe",yaml:"id: hunk-probe\nlanguage: kotlin\nrule:\n  pattern: BadName()\n",badExample:"val x = BadName()",goodExample:"val x = GoodName()",hunkExpectation:"no-match"};
    put(p,JSON.stringify([example]));const hunk=await cli(VALIDATOR,["--hunk-mode",p]);expect(hunk.returncode).toBe(1);expect(hunk.stdout).toContain("hunkExpectation=no-match");
    put(p,JSON.stringify([{...example,hunkExpectation:"same"}]));expect((await cli(VALIDATOR,["--hunk-mode",p])).returncode).toBe(0);
    put(p,"{}");expect((await cli(VALIDATOR,["--manifest",p])).returncode).toBe(2);
    const fix={...example,yaml:example.yaml+"fix: GoodName()\n",fixExamples:[{input:"val x = BadName()",output:"val x = GoodName()"}]};
    const registry=put(tmp+"/autofix-registry.json",JSON.stringify([{id:fix.id}]));
    expect(await validateAutofixRegistry(astGrepBinary()!,[fix],registry)).toEqual([]);
    expect((await validateAutofixRegistry(astGrepBinary()!,[{...fix,fixExamples:[{input:"val x = BadName()",output:"val x = StillWrong()"}]}],registry))[0][1]).toContain("fixExamples[1]");
    expect((await validateAutofixRegistry(astGrepBinary()!,[{...fix,fixExamples:[]}],registry))[0][1]).toContain("fixExamples");
  }finally{remove(tmp);}
});
test("canonical manifest YAML drift is checked only against canonical file content",()=>{
  const changed=entries.map((e,i)=>i===0?{...e,yaml:e.yaml+"\n# changed\n"}:e);
  expect(manifestYamlDrift(manifest,changed).length).toBeGreaterThan(0);
  expect(manifestYamlDrift("/tmp/synthetic-manifest.json",changed)).toEqual([]);
});
