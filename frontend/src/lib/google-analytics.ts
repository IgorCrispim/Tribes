// Única ponte com o gtag.js. Nada aqui fala com o Google antes do aceite.
import {
  canCollect,
  GA_MEASUREMENT_ID,
  getCookieDomains,
  isGoogleUrl,
  recordNavigation,
  type PageVisit,
} from "@/lib/analytics.mjs";
import { readConsent } from "@/lib/analytics-consent";
import { getPageTitle, isMeasurablePath } from "@/lib/site-routes.mjs";

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

let visit: PageVisit | null = null;
let isLoaded = false;
let isGuarded = false;

// O gtag.js só entende o objeto `arguments`; um array seria ignorado em silêncio.
const gtag: (...args: unknown[]) => void = function () {
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer?.push(arguments);
};

/**
 * `ga-disable` calculado na hora da leitura: o Next troca a URL antes dos efeitos,
 * e um valor fixo deixaria o gtag medir a rota privada nesse intervalo.
 */
function guardCollection() {
  if (isGuarded) return;
  Object.defineProperty(window, `ga-disable-${GA_MEASUREMENT_ID}`, {
    configurable: true,
    get: () => !canCollect({
      hostname: window.location.hostname,
      pathname: window.location.pathname,
      consent: readConsent(),
    }),
  });
  isGuarded = true;
}

/**
 * O `ga-disable` não vale para o que já está na fila do gtag.js, que é enviada até no
 * `pagehide`. Sem consentimento, o envio ao Google é barrado na saída. Só o consentimento
 * conta aqui: um page_view público ainda na fila pode sair depois de ir para rota privada.
 */
function blockSendingWithoutConsent() {
  const isBlocked = (url: string | URL) =>
    isGoogleUrl(url, window.location.href) && readConsent() !== "accepted";
  const nativeFetch = window.fetch;
  const nativeSendBeacon = navigator.sendBeacon;
  window.fetch = (input, init) => isBlocked(input instanceof Request ? input.url : input)
    ? Promise.resolve(new Response(null, { status: 204 }))
    : nativeFetch.call(window, input, init);
  // `true` para o gtag não tentar outro meio de envio.
  navigator.sendBeacon = (url, data) => isBlocked(url) || nativeSendBeacon.call(navigator, url, data);
}

function loadGtag(pageFields: Record<string, string>) {
  if (isLoaded) return;
  blockSendingWithoutConsent();
  window.dataLayer = window.dataLayer ?? [];
  gtag("consent", "default", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
  const privacyFields = {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  };
  // Antes do "js", que já dispara a configuração do contêiner: sem isto sai um page_view com a URL crua.
  gtag("set", { ...privacyFields, ...pageFields });
  gtag("js", new Date());
  // Sem campos de página no config: ele vence o "set" e prenderia os da primeira página.
  gtag("config", GA_MEASUREMENT_ID, privacyFields);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(script);
  isLoaded = true;
}

/** Chamar a cada troca de rota ou de consentimento; envia no máximo um page_view por navegação. */
export function syncPageView(pathname: string) {
  guardCollection();
  const { hostname, origin } = window.location;
  visit = recordNavigation(visit, { pathname, origin, documentReferrer: document.referrer });
  if (visit.sent || !isMeasurablePath(pathname) || !canCollect({ hostname, pathname, consent: readConsent() })) return;

  const pageFields = {
    page_location: `${origin}${pathname}`,
    page_referrer: visit.referrer,
    page_title: getPageTitle(pathname),
  };
  loadGtag(pageFields);
  gtag("set", pageFields);
  gtag("event", "page_view", pageFields);
  visit.sent = true;
}

function removeAnalyticsCookies() {
  const names = document.cookie.split(";")
    .map((cookie) => cookie.split("=")[0].trim())
    .filter((name) => name.startsWith("_ga"));
  for (const name of names) {
    for (const domain of getCookieDomains(window.location.hostname)) {
      document.cookie = `${name}=; Max-Age=0; Path=/${domain ? `; Domain=${domain}` : ""}`;
    }
  }
}

/** Sem consentimento: apaga os cookies e, se o gtag.js já rodou, recarrega a página. */
export function stopAnalytics() {
  removeAnalyticsCookies();
  // Recarregar descarta o gtag.js; a fila que ele tentar enviar na saída é barrada no transporte.
  if (isLoaded) window.location.reload();
}
