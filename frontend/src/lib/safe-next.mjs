const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;

export function safeInternalDestination(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048 ||
      !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || CONTROL_CHARACTERS.test(value)) {
    return null;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (decoded.includes("\\") || CONTROL_CHARACTERS.test(decoded) || decoded.startsWith("//")) return null;
  try {
    const base = "https://tribeyourself.com.br";
    const destination = new URL(value, base);
    if (destination.origin !== base || destination.username || destination.password) return null;
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return null;
  }
}
