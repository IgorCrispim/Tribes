export type ConsentChoice = "accepted" | "declined";
export type ConsentState = ConsentChoice | "undecided";
export interface PageVisit { pathname: string; referrer: string; sent: boolean }

export const GA_MEASUREMENT_ID: string;
export const ANALYTICS_HOSTNAME: string;
export const CONSENT_STORAGE_KEY: string;
export function isGoogleUrl(url: string | URL, baseUrl: string): boolean;
export function serializeConsent(choice: ConsentChoice): string;
export function parseConsent(raw: string | null): ConsentState;
export function canCollect(context: { hostname: string; pathname: string; consent: ConsentState }): boolean;
export function sanitizeReferrer(referrer: string, origin: string): string;
export function recordNavigation(
  visit: PageVisit | null,
  navigation: { pathname: string; origin: string; documentReferrer: string },
): PageVisit;
export function getCookieDomains(hostname: string): (string | null)[];
