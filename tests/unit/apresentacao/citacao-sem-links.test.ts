import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// O Estudo aberto mostra as Citações a quem não tem conta. Todo link do painel da Citação leva a uma tela de quem entrou
// (a Fonte, a ficha, as ligações da Passagem): com `leituraAberta` nenhum pode aparecer, senão o visitante cai na entrada
// com o aviso de sessão terminada. Guarda estática: cada `<Link` do arquivo tem de estar sob `!leituraAberta`. Um link
// novo sem a condição reprova aqui.

const FONTE = readFileSync(
  join(process.cwd(), "src", "modules", "conteudo", "citacao-afirmacao.tsx"),
  "utf8",
);

/** Quantos `<Link` aparecem e quantos estão logo depois de uma condição que começa por `!leituraAberta &&`. */
function contar(fonte: string): { links: number; guardados: number } {
  const links = fonte.match(/<Link\b/g)?.length ?? 0;
  const guardados = fonte.match(/\{!leituraAberta &&[^{}?]*\? \(\s*<Link\b/g)?.length ?? 0;
  return { links, guardados };
}

describe("painel da Citação na leitura aberta", () => {
  it("todo link do painel está sob !leituraAberta", () => {
    const { links, guardados } = contar(FONTE);
    expect(links).toBeGreaterThan(0);
    expect(guardados).toBe(links);
  });

  it("controle positivo: o instrumento acusa um link sem a condição", () => {
    const comLinkSolto = `${FONTE}\n{item.tipo === "ficha" ? (\n  <Link href="/acervo">x</Link>\n) : null}`;
    const { links, guardados } = contar(comLinkSolto);
    expect(guardados).toBeLessThan(links);
  });
});
