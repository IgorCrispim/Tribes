import { TribesLandingPage } from "@/components/tribes/landing-page";
import { buildPageMetadata } from "@/lib/page-metadata";

export const metadata = buildPageMetadata("/");

export default function HomePage() {
  return <TribesLandingPage />;
}
