import type { MetadataRoute } from "next";
import { origemPublica } from "@/modules/apresentacao/url-publica";

// As páginas públicas podem ser indexadas. As de quem entrou levam à entrada, e a administração e a API ficam fora.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/api/"] }],
    sitemap: `${origemPublica()}/sitemap.xml`,
  };
}
