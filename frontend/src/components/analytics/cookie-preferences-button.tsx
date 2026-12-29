"use client";

import { Suspense } from "react";
import { useAnalyticsEligibility } from "@/components/analytics/use-analytics-eligibility";
import { openCookiePreferences } from "@/lib/analytics-consent";

export function CookiePreferencesButton({ className }: { className?: string }) {
  return (
    <Suspense fallback={null}>
      <CookiePreferencesContent className={className} />
    </Suspense>
  );
}

function CookiePreferencesContent({ className }: { className?: string }) {
  const { isEligible } = useAnalyticsEligibility();
  if (!isEligible) return null;
  return <button type="button" className={className} onClick={openCookiePreferences}>Preferências de cookies</button>;
}
