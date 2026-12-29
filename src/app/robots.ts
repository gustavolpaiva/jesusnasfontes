import type { MetadataRoute } from "next";
import { urlBase } from "@/lib/env";

// As páginas públicas podem ser indexadas. As de quem entrou levam à entrada, e a administração e a API ficam fora.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/api/"] }],
    sitemap: `${urlBase()}/sitemap.xml`,
  };
}
