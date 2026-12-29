import { buildPageMetadata } from "@/lib/page-metadata";

export const metadata = buildPageMetadata("/explorar");

export default function ExploreLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
