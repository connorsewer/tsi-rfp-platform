export function leavesAnswer(to: URL) {
  const here = new URL(window.location.href);
  return to.pathname !== here.pathname || ["requirement", "version", "a", "show", "file"].some((k) => to.searchParams.get(k) !== here.searchParams.get(k));
}
