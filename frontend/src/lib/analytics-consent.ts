import { useSyncExternalStore } from "react";
import {
  CONSENT_STORAGE_KEY,
  parseConsent,
  serializeConsent,
  type ConsentChoice,
  type ConsentState,
} from "@/lib/analytics.mjs";

// Vale só quando o localStorage falha: nesse caso nada é considerado aceito.
let fallbackChoice: ConsentState | null = null;
let preferencesOpen = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function readConsent(): ConsentState {
  if (fallbackChoice) return fallbackChoice;
  try {
    return parseConsent(window.localStorage.getItem(CONSENT_STORAGE_KEY));
  } catch {
    return "undecided";
  }
}

export function saveConsent(choice: ConsentChoice) {
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, serializeConsent(choice));
    fallbackChoice = null;
  } catch {
    fallbackChoice = "declined";
    try {
      window.localStorage.removeItem(CONSENT_STORAGE_KEY);
    } catch {
      // Sem armazenamento; a recusa em memória basta nesta visita.
    }
  }
  preferencesOpen = false;
  notify();
}

export function openCookiePreferences() {
  preferencesOpen = true;
  notify();
}

/** `null` no servidor e durante a hidratação. */
export function useConsent() {
  return useSyncExternalStore<ConsentState | null>(subscribe, readConsent, () => null);
}

export function usePreferencesOpen() {
  return useSyncExternalStore(subscribe, () => preferencesOpen, () => false);
}
