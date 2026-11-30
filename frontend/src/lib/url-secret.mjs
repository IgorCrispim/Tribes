/** Capture a one-time link secret without ever requesting it from the server. */
export function captureUrlSecret() {
  const current = new URL(window.location.href);
  const secret = new URLSearchParams(current.hash.slice(1)).get("token") ??
    current.searchParams.get("token") ?? "";
  if (current.hash || current.searchParams.has("token")) {
    window.history.replaceState(null, "", current.pathname);
  }
  return secret;
}
