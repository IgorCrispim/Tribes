const PROVISION_KEY = "tribes-partner-social-provision";
const INVITATION_KEY = "tribes-partner-social-invitation";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type StoredSecret = { token: string; savedAt: number };

function read(key: string): StoredSecret | null {
  try {
    const value = sessionStorage.getItem(key);
    if (!value) return null;
    const parsed = JSON.parse(value) as StoredSecret;
    if (typeof parsed.token !== "string" || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch { return null; }
}

function save(key: string, token: string) {
  try { sessionStorage.setItem(key, JSON.stringify({ token, savedAt: Date.now() } satisfies StoredSecret)); }
  catch { /* The page keeps the secret in memory while the browser session remains open. */ }
}

function clear(key: string) {
  try { sessionStorage.removeItem(key); } catch { /* Session storage may be unavailable. */ }
}

export const getPartnerSocialProvisionToken = () => read(PROVISION_KEY)?.token ?? null;
export const setPartnerSocialProvisionToken = (token: string) => save(PROVISION_KEY, token);
export const clearPartnerSocialProvisionToken = () => clear(PROVISION_KEY);

export const getPartnerSocialInvitationToken = () => read(INVITATION_KEY)?.token ?? null;
export const setPartnerSocialInvitationToken = (token: string) => save(INVITATION_KEY, token);
export const clearPartnerSocialInvitationToken = () => clear(INVITATION_KEY);
