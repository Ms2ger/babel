export class C1 {
  get a() { return true };
  set a(x: number) { return };
}
export class C2 {
  get a() { return true || false };
  set ["a"](x: boolean) { return };
}
export class C3 {
  get a() { return true };
  set a(x) { return };
}

export class C4 {
  get a() { return true || false };
  set ["a"](x: boolean) { return };
}
export class C5 {
  get [Symbol.hasInstance]() { return true };
  set [globalThis.Symbol.hasInstance](x) { return };
}
export class C6 {
  get #a() { return true; }
  set #a(v) {}
}
export class C7 {
  get a(): any {return ""}
  set a(x: string) {}
  get b(): string {return ""}
  set b(x: any) {}
  get c(): string {return ""}
  set c(x: number) {}
}
export class C8 {
  get [0](): string { return "" }
  set [0](v) {}
}
export class C9 {
  get [0](): string { return "" }
  set ["0"](v) {}
}
