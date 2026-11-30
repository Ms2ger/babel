export declare class C02 {
  get a(): number;
  set a(x: number);
}
export declare class C03 {
  get a(): boolean;
  set ["a"](x: boolean);
}
export declare class C04 {
  get a(): boolean;
  set a(x: boolean);
}
export declare class C {
  get a(): boolean;
  set ["a"](x: boolean);
}
export declare class C2 {
  get [Symbol.hasInstance](): boolean;
  set [globalThis.Symbol.hasInstance](x: boolean);
}
export declare class C3 {
  #private;
}
export declare class C4 {
  get a(): any;
  set a(x: string);
  get b(): string;
  set b(x: any);
  get c(): string;
  set c(x: number);
}