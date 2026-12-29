import { usePathname } from "next/navigation";
import { ANALYTICS_HOSTNAME } from "@/lib/analytics.mjs";
import { useConsent } from "@/lib/analytics-consent";
import { isMeasurablePath } from "@/lib/site-routes.mjs";

/** Diz se o aviso e o link de preferências fazem sentido nesta página. */
export function useAnalyticsEligibility() {
  const pathname = usePathname();
  const consent = useConsent();
  const isEligible = consent !== null
    && window.location.hostname === ANALYTICS_HOSTNAME
    && isMeasurablePath(pathname);
  return { pathname, consent, isEligible };
}
