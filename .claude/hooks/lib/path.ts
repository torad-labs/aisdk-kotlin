/** Pathlib-compatible POSIX paths. Never erase .. before following symlinks. */
import {lstatSync,readlinkSync} from "node:fs";
import {isAbsolute} from "node:path";

/** Absolute spelling preserving parent components for OS path traversal. */
export function resolvePath(path:string,...parts:string[]):string{
  let result=path;
  for(const part of parts){
    if(isAbsolute(part))result=part;
    else if(part)result=result ? (result.endsWith("/")?result:result+"/")+part : part;
  }
  return isAbsolute(result)?result:process.cwd()+"/"+result;
}
/** Resolve existing symlinks and retain missing suffixes, like Path.resolve(strict=False). */
export function realPath(path:string,...parts:string[]):string{
  const seen=new Map<string,string[]|null>();
  function walk(queue:string[],initial:string[]):string[]{
    let current=[...initial];
    for(const part of queue){
      if(!part||part===".")continue;
      if(part===".."){current.pop();continue;}
      const candidate="/"+[...current,part].join("/");
      let link=false;
      try{link=lstatSync(candidate).isSymbolicLink();}
      catch(error){
        const code=(error as NodeJS.ErrnoException).code;
        if(!["ENOENT","ENOTDIR","EACCES"].includes(code??""))throw error;
      }
      if(!link){current.push(part);continue;}
      if(seen.has(candidate)){
        const cached=seen.get(candidate);
        if(cached===null){const error=new Error("Symlink loop from "+candidate) as NodeJS.ErrnoException;error.code="ELOOP";throw error;}
        current=[...cached!];continue;
      }
      seen.set(candidate,null);
      const target=readlinkSync(candidate);
      current=walk(target.split("/"),isAbsolute(target)?[]:current);
      seen.set(candidate,[...current]);
    }
    return current;
  }
  return "/"+walk(resolvePath(path,...parts).split("/"),[]).join("/");
}
