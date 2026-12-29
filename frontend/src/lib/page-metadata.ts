import type { Metadata } from "next";
import { getPageTitle, PAGES, type PagePath } from "@/lib/site-routes.mjs";

/** Título, descrição e canonical de uma página pública. */
export function buildPageMetadata(path: PagePath): Metadata {
  return {
    title: getPageTitle(path),
    description: PAGES[path].description,
    alternates: { canonical: path },
  };
}
