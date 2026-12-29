// Regras do Google Analytics sem dependência de navegador, para poderem ser testadas.
import { isMeasurablePath, SITE_URL } from "./site-routes.mjs";

/** ID público de medição do Google Analytics. */
export const GA_MEASUREMENT_ID = "G-T68DN1VR8F";
export const ANALYTICS_HOSTNAME = new URL(SITE_URL).hostname;
export const CONSENT_STORAGE_KEY = "tribes-analytics-consent";
const CONSENT_VERSION = 1;

const GOOGLE_DOMAINS = ["google-analytics.com", "analytics.google.com", "googletagmanager.com", "doubleclick.net", "google.com"];

export function isGoogleUrl(url, baseUrl) {
  // URL inválida segue para o fetch original, que devolve o erro como sempre.
  if (!URL.canParse(url, baseUrl)) return false;
  const { hostname } = new URL(url, baseUrl);
  return GOOGLE_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

export function serializeConsent(choice) {
  return JSON.stringify({ version: CONSENT_VERSION, choice });
}

export function parseConsent(raw) {
  try {
    const { version, choice } = JSON.parse(raw);
    if (version === CONSENT_VERSION && (choice === "accepted" || choice === "declined")) return choice;
  } catch {
    // Valor ausente ou corrompido conta como sem escolha.
  }
  return "undecided";
}

export function canCollect({ hostname, pathname, consent }) {
  return consent === "accepted" && hostname === ANALYTICS_HOSTNAME && isMeasurablePath(pathname);
}

/** Referrer que nunca carrega query, hash nem o caminho de uma página interna privada. */
export function sanitizeReferrer(referrer, origin) {
  let url;
  try {
    url = new URL(referrer);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (url.origin === origin && !isMeasurablePath(url.pathname)) return `${origin}/`;
  return `${url.origin}${url.pathname}`;
}

/** Acompanha a navegação mesmo sem consentimento, para o referrer sair certo. */
export function recordNavigation(visit, { pathname, origin, documentReferrer }) {
  if (visit?.pathname === pathname) return visit;
  const referrer = visit ? `${origin}${visit.pathname}` : documentReferrer;
  return { pathname, referrer: sanitizeReferrer(referrer, origin), sent: false };
}

/** Domínios onde o gtag pode ter gravado cookie: o host atual (sem Domain) e os pais. */
export function getCookieDomains(hostname) {
  const labels = hostname.split(".");
  const parents = labels.slice(0, -1).map((_, index) => `.${labels.slice(index).join(".")}`);
  return [null, ...parents];
}
