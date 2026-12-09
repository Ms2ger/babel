export function f() {
  const a = (() => {
    return 1;
  })();
  return `Hello, world!`;
}
