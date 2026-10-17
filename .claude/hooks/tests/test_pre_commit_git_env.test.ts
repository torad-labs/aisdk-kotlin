import {test,expect} from "bun:test";
import {chmodSync} from "node:fs";
import {ROOT,tempDir,put,remove,execute,cleanEnv} from "./helpers.ts";
test("real pre-commit entry scrubs absolute repository-local Git variables before the gate runs",async()=>{
  // Exercise the same absolute GIT_DIR/GIT_INDEX_FILE boundary as a linked
  // worktree without creating a worktree, branch, repository copy or commit.
  const tmp=tempDir(),env=cleanEnv();try{
    const victim=tmp+"/victim";expect((await execute(["git","init","-q",victim],{env})).returncode).toBe(0);
    const gate=put(victim+"/.claude/hooks/rules/ci-gate.sh",`#!/usr/bin/env bash
set -eu
scratch="${tmp}/scratch"
git init --quiet "$scratch"
git -C "$scratch" config user.name t
git -C "$scratch" config user.name > "${tmp}/probe.txt"
`);chmodSync(gate,0o755);
    const original=await Bun.file(victim+"/.git/config").text(),head=await Bun.file(victim+"/.git/HEAD").text();
    const result=await execute(["bash",ROOT+"/.githooks/pre-commit"],{cwd:victim,env:{...env,GIT_DIR:victim+"/.git",GIT_WORK_TREE:victim,GIT_INDEX_FILE:victim+"/.git/index"}});
    expect(result.returncode,result.stderr).toBe(0);expect(await Bun.file(tmp+"/probe.txt").text()).toBe("t\n");
    expect(await Bun.file(victim+"/.git/config").text()).toBe(original);expect(await Bun.file(victim+"/.git/HEAD").text()).toBe(head);
  }finally{remove(tmp);}
});
