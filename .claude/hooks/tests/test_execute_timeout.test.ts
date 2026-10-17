import {test,expect} from "bun:test";
import {readFileSync} from "node:fs";
import {execute,ProcessTimeout} from "../lib/runtime.ts";
import {tempDir,remove,cleanEnv} from "./helpers.ts";

test("execute times out and reaps only its immediate child while a live descendant retains both output pipes",async()=>{
  const dir=tempDir();
  let parentPid:number|undefined,descendantPid:number|undefined,watchdog:ReturnType<typeof setTimeout>|undefined;
  let outcome:Promise<unknown>|undefined;
  try {
    // This is a real child/descendant process boundary, not a stream mock. The
    // descendant keeps both captured pipes open after SIGKILL ends the shell.
    const script='sleep 30 &\nprintf "%s\\n" "$!" > "$1/descendant.pid"\nprintf "%s\\n" "$$" > "$1/parent.pid"\nwait';
    outcome=execute(["/bin/sh","-c",script,"timeout-regression",dir],{timeout:300,env:cleanEnv()})
      .then(result=>result,error=>error);
    const result=await Promise.race([
      outcome,
      new Promise(resolve=>{watchdog=setTimeout(()=>resolve("deadline waited for descendant EOF"),3000);})
    ]);
    parentPid=Number(readFileSync(dir+"/parent.pid","utf8").trim());
    descendantPid=Number(readFileSync(dir+"/descendant.pid","utf8").trim());
    expect(result).toBeInstanceOf(ProcessTimeout);
    expect(()=>process.kill(parentPid!,0)).toThrow();
    expect(()=>process.kill(descendantPid!,0)).not.toThrow();
  } finally {
    if(watchdog)clearTimeout(watchdog);
    // Clean up only the processes this regression created, even if the old
    // implementation held the result until the watchdog fired.
    for(const file of ["parent","descendant"]){
      let pid=file==="parent"?parentPid:descendantPid;
      if(!pid)try{pid=Number(readFileSync(dir+"/"+file+".pid","utf8").trim());}catch{}
      if(pid)try{process.kill(pid,"SIGKILL");}catch{}
    }
    await outcome;
    remove(dir);
  }
});
