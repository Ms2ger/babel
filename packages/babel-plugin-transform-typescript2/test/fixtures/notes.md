Reviewed tests
--------------

- oxc-error/infer-return-type
  - Need to fix case where nothing is exported
- oxc/strip-internal
  - @internal feature seems unsupported in babel or typescript, making this test irrelevant
- oxc/signatures
  - Missing support for getter-setter inference in interfaces
  - Also object getter-setter inference inside `export type A`