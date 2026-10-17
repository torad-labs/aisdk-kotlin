/** Repo-local result contract. This is a value export, not just a type. */
export type ResultKind = "block" | "warn" | "pass";
export class HookResult {
  constructor(public kind: ResultKind, public payload: string, public module_name: string) {}
}
