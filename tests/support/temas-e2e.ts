import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { urlDoPapel } from "../../src/db/url";
import { conferirBancoDescartavel } from "./propostas-de-fonte-e2e";

type Ambiente = Record<string, string | undefined>;

/** Conteúdo real, preparado antes de subir o servidor; só no banco descartável desta execução. */
export async function semearTemas(env: Ambiente): Promise<void> {
  conferirBancoDescartavel(env.DATABASE_URL_OWNER);
  const { carregarEdicao, conjuntoDoRegistro, lerEdicaoVerificada, shaDoLock } = await import(
    "../../scripts/ingest/carregar-biblia"
  );
  const { lerRegistro } = await import("../../scripts/ingest/fontes");
  const { carregarTabela } = await import("../../scripts/ingest/parser-f4");
  const { carregarTemas } = await import("../../scripts/temas/carregar");
  const { lerTemas } = await import("../../scripts/temas/validar");
  const { carregarRascunhos } = await import("../../scripts/acervo/carregar-rascunhos");
  const { interpretarFichaYaml, interpretarFonteYaml } = await import(
    "../../src/modules/acervo/schemas"
  );
  const { carregarFontes } = await import("../../scripts/acervo/carregar");
  const { lerDerivado, lerLock, CAMINHO_LOCK, PASTA_DERIVADOS } = await import(
    "../../scripts/acervo/derivados"
  );
  const dados = await lerTemas();
  const citacoes = dados.arquivos.flatMap((a) => a.notas.flatMap((n) => n.citacoes));
  const fichas = new Set(citacoes.flatMap((c) => (c.alvo === "ficha" ? [c.ficha] : [])));
  const fontes = new Set(citacoes.flatMap((c) => (c.alvo === "paragrafo" ? [c.fonte] : [])));
  const arquivoMateus = carregarTabela().find((l) => l.livro === 40)?.arquivo;
  if (!arquivoMateus) throw new Error("Mateus ausente da tabela de livros");
  const tr = await lerEdicaoVerificada("tr", { arquivos: [arquivoMateus] });
  const conjunto = conjuntoDoRegistro(await lerRegistro(), await shaDoLock());
  const cliente = new pg.Client({
    connectionString: urlDoPapel("carga", { agrupada: false }, env),
  });
  await cliente.connect();
  try {
    await carregarEdicao(tr.versiculos, {
      edicao: "tr",
      conjunto,
      marcadores: tr.marcadores,
      mesclados: tr.mesclados,
      cliente,
    });
    // Só as Fontes que as notas citam: os recortes das outras suítes continuam disponíveis.
    const lock = lerLock(CAMINHO_LOCK);
    for (const slug of fontes) {
      const fonte = interpretarFonteYaml(
        readFileSync(path.resolve("content/acervo/fontes", `${slug}.yaml`), "utf8"),
        slug,
      );
      await carregarFontes([{ fonte, derivado: lerDerivado(PASTA_DERIVADOS, lock, slug) }], {
        cliente,
      });
    }
    for (const slug of fichas) {
      const ficha = interpretarFichaYaml(
        readFileSync(path.resolve("data/acervo-ia/fichas", `${slug}.yaml`), "utf8"),
        slug,
      );
      await carregarRascunhos([ficha], { cliente });
      const resultado = await cliente.query<{ resultado: string }>(
        `select acervo.publicar_ficha_revisada_por_ia(f.fonte_id, f.conteudo_hash, 1) as resultado
         from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id where o.slug = $1`,
        [slug],
      );
      if (!["marcada", "inalterada"].includes(resultado.rows[0]?.resultado ?? ""))
        throw new Error("Ficha do Tema não foi publicada para o e2e");
    }
    const codigo = await carregarTemas(dados, { cliente });
    if (codigo !== 0) throw new Error(`Carga dos Temas no e2e saiu com código ${codigo}`);
  } finally {
    await cliente.end();
  }
}

/** Amostras do corpo de CADA Estudo: controle contra vazamento também na resposta serializada. */
export async function amostrasDosCorposDoTema(): Promise<string[]> {
  conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
  const cliente = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await cliente.connect();
  try {
    const r = await cliente.query<{ corpo: string }>(
      `select e.corpo_md as corpo from conteudo.tema_estudo t join conteudo.estudo e on e.id = t.estudo_id
       where t.tema_id = 'sermao-do-monte' order by t.ordem`,
    );
    return r.rows.map(({ corpo }) => {
      const amostra = corpo
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .find((p) => p.length > 100 && !/^[#<>{[*_]/.test(p));
      if (!amostra) throw new Error("Estudo do Tema sem parágrafo de controle");
      return amostra.slice(0, 100);
    });
  } finally {
    await cliente.end();
  }
}
