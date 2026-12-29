export type PagePath =
  | "/" | "/como-funciona" | "/explorar" | "/faq" | "/sobre" | "/para-quem" | "/criadores"
  | "/cadastro" | "/privacidade";

export const SITE_URL: string;
export const PRIVACY_PATH: "/privacidade";
export const PAGES: Record<PagePath, { heading: string; description: string }>;
export const SITEMAP_PATHS: PagePath[];
export const NOINDEX_PATH_PREFIXES: string[];
export function isMeasurablePath(pathname: string): pathname is PagePath;
export function getPageTitle(path: PagePath): string;
