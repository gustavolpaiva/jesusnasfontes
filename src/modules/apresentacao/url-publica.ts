import { urlBase } from "@/lib/env";

type Fonte = Record<string, string | undefined>;

/**
 * O endereço que vai ao buscador e à prévia de link (canonical, `og:url`, robots e sitemap). Ordem: `APP_URL`; o
 * domínio de produção que a Vercel informa (`VERCEL_PROJECT_PRODUCTION_URL`), para o endereço nunca ser o de um deploy
 * (`*.vercel.app`); por fim o `urlBase()` de sempre. Nunca lança: o layout raiz o chama ao montar TODA página, e um
 * `APP_URL` malformado derrubaria o site inteiro, a entrada inclusive (achado da revisão de segurança, 29/12/2026).
 */
export function urlPublica(fonte: Fonte = process.env): URL {
  const candidatos = [
    fonte.APP_URL,
    fonte.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${fonte.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ];
  for (const candidato of candidatos) {
    const url = comoUrl(candidato);
    if (url) return url;
  }
  return comoUrl(urlBaseSegura(fonte)) ?? new URL("http://localhost:3000");
}

function urlBaseSegura(fonte: Fonte): string | undefined {
  try {
    return urlBase(fonte);
  } catch {
    return undefined;
  }
}

function comoUrl(texto: string | undefined): URL | null {
  if (!texto || texto.trim() === "") return null;
  try {
    const url = new URL(texto.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** O mesmo endereço, como texto sem barra no fim, para montar caminhos. */
export function origemPublica(fonte: Fonte = process.env): string {
  return urlPublica(fonte).origin;
}
