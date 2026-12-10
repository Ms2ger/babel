export function f() {
  const a = (() => {
    return 1;
  })();
  return `Hello, world!`;
}
export function g() {
  function a() {
    return 1;
  }
  return `Hello, world!`;
}
