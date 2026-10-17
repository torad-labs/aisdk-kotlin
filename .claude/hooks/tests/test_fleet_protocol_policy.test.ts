import {test,expect} from "bun:test";
import {mkdirSync,writeFileSync,rmSync,symlinkSync} from "node:fs";
import {realPath} from "../lib/path.ts";
import {ROOT,hook,blocked,tempDir,put,remove,execute,cleanEnv} from "./helpers.ts";
const shell=(command:string,builder=false)=>({tool_name:"Bash",cwd:ROOT,...(builder?{fleet_role:"builder"}:{}),tool_input:{command}});
const owned="docs/audit-remediation-backlog.md";
test("builder ownership, role-agnostic history, wrappers, staging and prose boundaries",async()=>{
  const cases:[string,boolean,boolean][]=[
    ["git push origin main",true,true],['git "push" origin main',true,true],["bash -c 'git push origin main'",true,true],["env GIT_TRACE=1 git push origin main",true,true],
    ["env -C "+ROOT+" nice -n 2 timeout -k 1 5 stdbuf -o L git push origin main",true,true],
    ["bash -c 'echo ok'",true,false],["git add docs/gate-hardening-backlog.md src/Foo.kt",true,true],
    ["git add src/commonMain/kotlin/ai/torad/aisdk/Foo.kt",true,false],["git add .",true,true],["git add -A",true,true],["git add -u",true,true],["git add --all",true,true],["git add src/",true,true],
    ["git commit -am x",true,true],["git commit --all -m x",true,true],["printf x > "+owned,true,true],
    ["git commit --no-verify -m x",false,true],['git commit "--no-verify" -m x',false,true],["git commit -n -m x",false,true],
    ["git push --no-verify",false,true],["git push --force origin main",false,true],["git push origin +HEAD:main",false,true],
    ["git push --force-with-lease=main:abc123 origin main",false,false],
    ['git commit -m "guards block --no-verify and git push --force misuse"',false,false],
    ['git commit -m "docs/audit-remediation-backlog.md"',true,false],
    ["cat <<EOF\nplease run git push origin main\nEOF",true,false],
    ["cat "+owned,true,false],["git diff -- "+owned,true,false],["git restore "+owned,true,true],
    ["git push 'unterminated",true,true],["# comment with an unmatched quote '\ngit push origin main",true,true],
    ["echo ok\ngit push origin main",true,true],["echo git push origin main",true,false],
  ];
  for(const [command,builder,block] of cases){const r=await hook(shell(command,builder));expect(blocked(r),command+"\n"+r.stdout+r.stderr).toBe(block);}
});
test("list-form commands and owned patch headers are scoped, not patch prose",async()=>{
  expect(blocked(await hook({tool_name:"shell",fleet_role:"builder",tool_input:{command:["bash","-lc","git push origin main"]}}))).toBe(true);
  for(const tool of ["Write","Edit","NotebookEdit"]){
    expect(blocked(await hook({tool_name:tool,fleet_role:"builder",tool_input:{file_path:ROOT+"/"+owned,content:"x"}}))).toBe(true);
    expect(blocked(await hook({tool_name:tool,tool_input:{file_path:ROOT+"/"+owned,content:"x"}}))).toBe(false);
  }
  const patch=(target:string,body:string)=>({tool_name:"apply_patch",fleet_role:"builder",tool_input:{command:`*** Begin Patch\n*** Update File: ${target}\n@@\n+${body}\n*** End Patch\n`}});
  expect(blocked(await hook(patch("README.md","Mention "+owned)))).toBe(false);
  expect(blocked(await hook(patch(owned,"status")))).toBe(true);
  expect(blocked(await hook(patch("README.md","status\n*** Move to: "+owned)))).toBe(true);
});
test("ledger CLI, nested edit paths and loud operator override retain their policy",async()=>{
  for(const tool of ["Write","Edit","MultiEdit","NotebookEdit"]){
    const e={tool_name:tool,cwd:ROOT,tool_input:{file_path:"dev/measurements.toml",content:"x",old_string:"x",new_string:"y",edits:[{old_string:"x",new_string:"y"}]}};
    expect(blocked(await hook(e))).toBe(true);
  }
  expect(blocked(await hook({tool_name:"MultiEdit",cwd:ROOT,tool_input:{edits:[{file_path:"dev/measurements.toml",new_string:"x"}]}}))).toBe(true);
  const r=await hook({tool_name:"Write",tool_input:{file_path:ROOT+"/dev/measurements.toml",content:"x"}},{...cleanEnv(),AISDK_LEDGER_RAW_OK:"1"});
  expect(blocked(r)).toBe(false);expect(r.stderr).toContain("override allowed");
  expect(blocked(await hook(shell("python3 dev/measurements_ledger.py list")))).toBe(false);
  expect(blocked(await hook({tool_name:"Write",tool_input:{file_path:ROOT+"/dev/not-measurements.toml",content:"x"}}))).toBe(false);
});
test("new parallel-copy names block for code, warn for prose, allow existing files",async()=>{
  for(const suffix of ["_v2.kt","_v٢.kt","_new.py","_final.yaml","_old.kts","_backup.ts","_copy.ts"]){
    expect(blocked(await hook({tool_name:"Write",tool_input:{file_path:ROOT+"/Untouched"+suffix,content:""}}))).toBe(true);
  }
  const r=await hook({tool_name:"Write",tool_input:{file_path:ROOT+"/docs/release_final.md",content:"# Final\n"}});expect(blocked(r)).toBe(false);expect(r.stderr).toContain("parallel-copy suffix");
  const tmp=tempDir();try{const p=put(tmp+"/Existing_copy.ts","old");expect(blocked(await hook({tool_name:"Write",tool_input:{file_path:p,content:"new"}}))).toBe(false);}finally{remove(tmp);}
});
test("shell source writes and generated ABI dumps block without blocking reads or approved generators",async()=>{
  const target=ROOT+"/src/commonMain/kotlin/ai/torad/aisdk/ShellWriteTarget.kt";
  for(const cmd of [
    `cat <<'EOF' > ${target}\npackage x\nEOF`,
    `python3 - <<'PY'\nfrom pathlib import Path\nPath('${target}').write_text('package x')\nPY`,
    `printf 'package x' | tee ${target}`,`env LC_ALL=C sed -i 's/a/b/' ${target}`,
    `perl -i -pe 's/a/b/' ${target}`,`bash -c 'echo x > ${target}'`,
    "bun -e \"Bun.write('.claude/hooks/new.ts', 'text')\"",
    "echo x > .claude/hooks/new.ts","echo x > .claude/hooks/rules/rule.yaml"
  ])expect(blocked(await hook(shell(cmd))),cmd).toBe(true);
  for(const cmd of [
    "cat src/commonMain/kotlin/ai/torad/aisdk/Generate.kt","bash -c 'cat src/commonMain/kotlin/ai/torad/aisdk/Generate.kt'",
    "python3 - <<'PY'\ntarget = 'src/commonMain/kotlin/ai/torad/aisdk/Generate.kt'\nprint(target)\nPY",
    "ast-grep run --pattern 'println($A)' --rewrite 'logger.info($A)' src/commonMain/kotlin",
    "ast-grep scan --update-all src/commonMain/kotlin","./gradlew updateKotlinAbi","./gradlew :module:updateKotlinAbi"
  ])expect(blocked(await hook(shell(cmd))),cmd).toBe(false);
  for(const path of ["api/torad-aisdk.klib.api","api/jvm/torad-aisdk.api"]){
    expect(blocked(await hook({tool_name:"Edit",cwd:ROOT,tool_input:{file_path:path,old_string:"old",new_string:"new"}}))).toBe(true);
    expect(blocked(await hook(shell(`cat <<'EOF' >> ${path}\napi\nEOF`)))).toBe(true);
  }
});
test("symlinks are followed before .. and Unicode spaces remain filename bytes",async()=>{
  const tmp=tempDir();try{
    mkdirSync(tmp+"/outside/deep",{recursive:true});symlinkSync(tmp+"/outside/deep",tmp+"/link");
    expect(realPath(tmp+"/link/../file")).toBe(tmp+"/outside/file");
    const command="echo ok git push origin main";
    expect(blocked(await hook(shell(command,true)))).toBe(false);
  }finally{remove(tmp);}
});
test("published amend consults the selected repository and allows an unpublished HEAD without creating commits",async()=>{
  const env=cleanEnv(),head=await execute(["git","rev-parse","HEAD"],{cwd:ROOT,env}),objects=await execute(["git","rev-parse","--git-path","objects"],{cwd:ROOT,env});
  expect(head.returncode).toBe(0);expect(objects.returncode).toBe(0);
  const tmp=tempDir();try{
    for(const name of ["published","local"]){
      const dir=tmp+"/"+name;expect((await execute(["git","init","-q",dir],{env})).returncode).toBe(0);
      put(dir+"/.git/objects/info/alternates",realPath(ROOT,objects.stdout.trim())+"\n");
      put(dir+"/.git/HEAD",head.stdout.trim()+"\n");
    }
    put(tmp+"/published/.git/refs/remotes/origin/main",head.stdout.trim()+"\n");
    const e={...shell("git commit --amend -m rewritten"),cwd:tmp+"/published"};
    expect(blocked(await hook(e))).toBe(true);
    expect(blocked(await hook({...e,cwd:tmp+"/local"}))).toBe(false);
    expect(blocked(await hook({...e,cwd:tmp+"/local",tool_input:{command:`git -C ${tmp}/published commit --amend -m rewritten`}}))).toBe(true);
  }finally{remove(tmp);}
});
