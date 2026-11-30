export class C02 {
  get a() { return true };
  set a(x: number) { return };
}
export class C03 {
  get a() { return true || false };
  set ["a"](x: boolean) { return };
}
export class C04 {
  get a() { return true };
  set a(x) { return };
}

export class C {
  get a() { return true || false };
  set ["a"](x: boolean) { return };
}
export class C2 {
  get [Symbol.hasInstance]() { return true };
  set [globalThis.Symbol.hasInstance](x) { return };
}
export class C3 {
  get #a() { return true; }
  set #a(v) {}
}
export class C4 {
  get a(): any {return ""}
  set a(x: string) {}
  get b(): string {return ""}
  set b(x: any) {}
  get c(): string {return ""}
  set c(x: number) {}
}