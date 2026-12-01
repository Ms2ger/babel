export declare class C1 {
  get a(): number;
  set a(x: number);
}
export declare class C2 {
  get a(): boolean;
  set ["a"](x: boolean);
}
export declare class C3 {
  get a(): boolean;
  set a(x: boolean);
}
export declare class C4 {
  get a(): boolean;
  set ["a"](x: boolean);
}
export declare class C5 {
  get [Symbol.hasInstance](): boolean;
  set [globalThis.Symbol.hasInstance](x: boolean);
}
export declare class C6 {
  #private;
}
export declare class C7 {
  get a(): any;
  set a(x: string);
  get b(): string;
  set b(x: any);
  get c(): string;
  set c(x: number);
}
export declare class C8 {
  get [0](): string;
  set [0](v: string);
}
export declare class C9 {
  get [0](): string;
  set ["0"](v: string);
}