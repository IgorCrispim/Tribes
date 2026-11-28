import type { Metadata } from "next";
import { PartnerKeyClaim } from "@/components/partner-key-claim";

export const metadata: Metadata = {
  title: "Visualizar chave de API | Tribes",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ClaimPartnerKeyPage() {
  return <PartnerKeyClaim />;
}
