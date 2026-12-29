import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-routes.mjs";

// Nada é bloqueado: a home depende de /api/auth/me para aparecer, e as páginas privadas
// precisam ser lidas para o buscador enxergar o noindex.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
