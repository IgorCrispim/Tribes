"use client";

import { Suspense, useEffect } from "react";
import { ConsentBanner } from "@/components/analytics/consent-banner";
import { useAnalyticsEligibility } from "@/components/analytics/use-analytics-eligibility";
import { saveConsent, usePreferencesOpen } from "@/lib/analytics-consent";
import { stopAnalytics, syncPageView } from "@/lib/google-analytics";

export function Analytics() {
  return (
    <Suspense fallback={null}>
      <AnalyticsContent />
    </Suspense>
  );
}

function AnalyticsContent() {
  const { pathname, consent, isEligible } = useAnalyticsEligibility();
  const preferencesOpen = usePreferencesOpen();

  useEffect(() => {
    if (consent === null) return;
    syncPageView(pathname);
    if (consent !== "accepted") stopAnalytics();
  }, [pathname, consent]);

  if (!isEligible || consent === null) return null;
  if (consent !== "undecided" && !preferencesOpen) return null;
  return <ConsentBanner consent={consent} shouldFocus={preferencesOpen} onChoose={saveConsent} />;
}
