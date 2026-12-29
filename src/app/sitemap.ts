import type { MetadataRoute } from "next";
import { origemPublica } from "@/modules/apresentacao/url-publica";

/** As páginas que qualquer pessoa abre sem conta. Lista fechada: rota pública nova entra aqui à mão. */
export const PAGINAS_PUBLICAS = [
  "/",
  "/estudo-aberto",
  "/sobre",
  "/creditos",
  "/privacidade",
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const base = origemPublica();
  return PAGINAS_PUBLICAS.map((caminho) => ({ url: `${base}${caminho === "/" ? "" : caminho}` }));
}
