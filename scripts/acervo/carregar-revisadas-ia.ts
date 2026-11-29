// pnpm acervo:ia:load — o passo do build que carrega as fichas e as propostas de Grau e de Citação VERSIONADAS e as publica como
// "revisadas por IA" (plano 02-28, D-25 e D-26), como o passo do Acervo carrega as Fontes: idempotente, sem rede, falhando alto.
//
//   1. confere o lock e os arquivos de `data/acervo-ia` (sha256, bytes, orçamento, tetos) ANTES de abrir qualquer conexão;
//   2. como `jnf_carga`: carrega as fichas (conteúdo), marca cada uma pela função `acervo.publicar_ficha_revisada_por_ia`, carrega as
//      propostas e as Citações e marca cada Grau pela função `acervo.publicar_grau_revisado_por_ia`, e tira a MARCA das `retiradas`;
//   3. NUNCA apaga ficha, Fonte, Afirmação nem coisa aprovada por humano; NUNCA leva a `revisao` para trás (o banco guarda a revisão
//      de cada marca, e um build de uma versão anterior pula com aviso, saída 0); NUNCA sobrescreve a ficha que um Admin verificou
//      (recusa com `conflito: ficha <slug>`, saída 3, sem escrever); e recusa, com `recusada: ...` e saída 3, o que passaria do teto.
//
// Nenhuma verificação nem aprovação é criada: este passo só chama funções que escrevem a marca de IA. A saída traz só rótulos, slugs e
// contagens, nunca texto de ficha. Nenhum módulo de rede é importado.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { registrarErro } from "../../src/lib/registro";
import { hashDaFicha, itensDaFicha } from "../../src/modules/acervo/hash-ficha";
import {
  ErroContrato,
  type FichaYaml,
  interpretarFichaYaml,
} from "../../src/modules/acervo/schemas";
import { abrirCarga, ErroCarga } from "../ingest/carregar-biblia";
import {
  carregarPropostas,
  carregarRascunhos,
  type GuardaDeFicha,
  lerPropostasConferidas,
  type ResultadoPropostas,
} from "./carregar-rascunhos";
import {
  ARQUIVO_DOS_GRAUS,
  CAMINHO_LOCK_IA,
  ErroPublicacaoIa,
  type LockIa,
  lerLockIa,
  PASTA_DAS_FICHAS,
  PASTA_IA,
  verificarPublicacaoIa,
} from "./publicacao-ia";

/** O código com que o passo sai quando ao menos uma ficha foi recusada (conflito com verificação humana ou teto). */
export const CODIGO_DE_RECUSA = 3;

export type ResultadoDaPublicacaoIa = {
  fichas: {
    inseridas: number;
    atualizadas: number;
    inalteradas: number;
    removidas: number;
    citacoesSoltas: number;
  };
  marcasDeFicha: {
    marcadas: number;
    inalteradas: number;
    puladasPorRevisao: number;
    retiradas: number;
  };
  conflitos: string[];
  recusadas: string[];
  propostas: Pick<ResultadoPropostas, "inseridas" | "atualizadas" | "inalteradas" | "removidas"> & {
    puladasPorFicha: number;
    jaAprovadas: number;
  };
  graus: { marcados: number; inalterados: number; pulados: number; puladosPorRevisao: boolean };
};

type OpcoesDaPublicacaoIa = {
  pasta?: string;
  lock?: string;
  abrir?: () => Promise<pg.Client>;
  escrever?: (linha: string) => void;
};

type LinhaDoBanco = {
  slug: string;
  conteudo_hash: string;
  revisao_marca: number | null;
  verificada: boolean;
};

const lerFichasDe = (pasta: string, lock: LockIa): { ficha: FichaYaml; revisao: number }[] =>
  Object.keys(lock.arquivos)
    .filter((n) => n.startsWith(`${PASTA_DAS_FICHAS}/`))
    .sort()
    .map((nome) => ({
      ficha: interpretarFichaYaml(readFileSync(path.join(pasta, nome), "utf8"), nome),
      revisao: (lock.arquivos[nome] as { revisao: number }).revisao,
    }));

function citaFicha(
  p: { citacoes?: readonly { alvo: string; ficha?: string }[] },
  slugs: ReadonlySet<string>,
): boolean {
  return (p.citacoes ?? []).some(
    (c) => c.alvo === "ficha" && c.ficha !== undefined && slugs.has(c.ficha),
  );
}

export async function carregarRevisadasIa(
  opcoes: OpcoesDaPublicacaoIa = {},
): Promise<ResultadoDaPublicacaoIa> {
  const pasta = opcoes.pasta ?? PASTA_IA;
  const escrever = opcoes.escrever ?? ((l: string) => console.log(l));

  // ───── tudo o que se confere SEM conexão: o lock, os arquivos, o contrato de cada ficha e de cada proposta
  const lock = lerLockIa(opcoes.lock ?? CAMINHO_LOCK_IA);
  const conferido = verificarPublicacaoIa(pasta, lock);
  const fichas = lerFichasDe(pasta, lock);
  const slugsDasFichas = new Set(fichas.map((f) => f.ficha.slug));
  for (const r of lock.retiradas)
    if (slugsDasFichas.has(r))
      throw new ErroPublicacaoIa(`ficha ${r}: está em retiradas e também no conjunto publicado`);
  const propostas = conferido.graus > 0 ? lerPropostasConferidas(pasta) : [];
  // Toda Citação de ficha de uma proposta aponta para um item que o arquivo da ficha TEM: conferido aqui, sem conexão, porque a
  // carga das fichas solta Citação de item que sai e uma proposta que ainda o cita deixaria a Afirmação sem Citação no banco.
  const itensDasFichas = new Map(
    fichas.map((f) => [f.ficha.slug, new Set(itensDaFicha(f.ficha).map((i) => i.id))]),
  );
  for (const p of propostas)
    for (const c of p.citacoes ?? []) {
      if (c.alvo !== "ficha") continue;
      const itens = itensDasFichas.get(c.ficha);
      if (itens && !itens.has(`${c.ficha}/${c.item}`))
        throw new ErroPublicacaoIa(
          `proposta ${p.afirmacao}: o item ${c.ficha}/${c.item} não existe no arquivo da ficha`,
        );
    }
  const revisaoDosGraus = lock.arquivos[ARQUIVO_DOS_GRAUS]?.revisao ?? 1;

  const resultado: ResultadoDaPublicacaoIa = {
    fichas: { inseridas: 0, atualizadas: 0, inalteradas: 0, removidas: 0, citacoesSoltas: 0 },
    marcasDeFicha: { marcadas: 0, inalteradas: 0, puladasPorRevisao: 0, retiradas: 0 },
    conflitos: [],
    recusadas: [],
    propostas: {
      inseridas: 0,
      atualizadas: 0,
      inalteradas: 0,
      removidas: 0,
      puladasPorFicha: 0,
      jaAprovadas: 0,
    },
    graus: { marcados: 0, inalterados: 0, pulados: 0, puladosPorRevisao: false },
  };

  const cliente = await (opcoes.abrir ?? abrirCarga)();
  try {
    // ───── o que o banco já tem das fichas deste conjunto
    const noBanco = new Map(
      (
        await cliente.query<LinhaDoBanco>(
          `select o.slug, f.conteudo_hash, p.revisao as revisao_marca,
                  acervo.ficha_verificada_por_humano(o.slug) as verificada
             from acervo.fonte o
             join acervo.ficha f on f.fonte_id = o.id
             left join acervo.publicacao_ia_ficha p on p.ficha_id = f.fonte_id
            where o.tipo_texto = 'ficha' and o.slug = any($1::text[])`,
          [[...slugsDasFichas]],
        )
      ).rows.map((l) => [l.slug, l]),
    );
    const marcasNoBanco = Number(
      (await cliente.query("select count(*)::int as n from acervo.publicacao_ia_ficha")).rows[0].n,
    );

    const acervoPorCarregar: FichaYaml[] = [];
    const comRevisaoDeArquivo = new Map<string, number>();
    const puladas = new Set<string>();
    let novasMarcas = 0;
    for (const { ficha, revisao } of fichas) {
      const l = noBanco.get(ficha.slug);
      if (l && l.revisao_marca !== null && l.revisao_marca > revisao) {
        puladas.add(ficha.slug);
        resultado.marcasDeFicha.puladasPorRevisao++;
        escrever(
          `aviso: ficha ${ficha.slug}: o banco já tem a revisão ${l.revisao_marca} e este build traz a ${revisao}; a carga não a tocou.`,
        );
        continue;
      }
      if (l?.verificada && l.conteudo_hash !== hashDaFicha(ficha, itensDaFicha(ficha))) {
        resultado.conflitos.push(ficha.slug);
        escrever(`conflito: ficha ${ficha.slug}`);
        continue;
      }
      if (!l || l.revisao_marca === null) {
        if (marcasNoBanco + novasMarcas >= lock.teto_fichas) {
          resultado.recusadas.push(ficha.slug);
          escrever(`recusada: ficha ${ficha.slug} (acima de teto_fichas ${lock.teto_fichas})`);
          continue;
        }
        novasMarcas++;
      }
      acervoPorCarregar.push(ficha);
      comRevisaoDeArquivo.set(ficha.slug, revisao);
    }

    // ───── conteúdo das fichas (uma transação, trava consultiva da carga do Acervo)
    // A decisão de escrever ou não a ficha é tomada AQUI DENTRO, depois de travar a linha da ficha: o que se leu antes da transação
    // (acima) pode ter mudado (um Admin verificou a ficha, ou outro build, de revisão maior, chegou no meio). `verificar_ficha` trava a
    // mesma linha, então uma verificação em curso termina antes desta guarda ler, e uma que chegar depois confere o hash NOVO e falha.
    const guarda: GuardaDeFicha = async (c, ficha) => {
      const l = (
        await c.query<LinhaDoBanco>(
          `select o.slug, f.conteudo_hash, p.revisao as revisao_marca,
                  acervo.ficha_verificada_por_humano(o.slug) as verificada
             from acervo.fonte o
             join acervo.ficha f on f.fonte_id = o.id
             left join acervo.publicacao_ia_ficha p on p.ficha_id = f.fonte_id
            where o.tipo_texto = 'ficha' and o.slug = $1
              for update of f`,
          [ficha.slug],
        )
      ).rows[0];
      if (!l) return "seguir";
      const revisao = comRevisaoDeArquivo.get(ficha.slug) ?? 0;
      if (l.revisao_marca !== null && l.revisao_marca > revisao) return "pulada";
      if (l.verificada && l.conteudo_hash !== hashDaFicha(ficha, itensDaFicha(ficha)))
        return "conflito";
      return "seguir";
    };
    if (acervoPorCarregar.length > 0) {
      const r = await carregarRascunhos(acervoPorCarregar, { cliente, guarda });
      resultado.fichas = {
        inseridas: r.inseridas,
        atualizadas: r.atualizadas,
        inalteradas: r.inalteradas,
        removidas: r.removidas,
        citacoesSoltas: r.citacoesSoltas,
      };
      for (const g of r.guardadas) {
        comRevisaoDeArquivo.delete(g.slug);
        if (g.motivo === "conflito") {
          resultado.conflitos.push(g.slug);
          escrever(`conflito: ficha ${g.slug}`);
        } else {
          puladas.add(g.slug);
          resultado.marcasDeFicha.puladasPorRevisao++;
          escrever(
            `aviso: ficha ${g.slug}: o banco passou a ter uma revisão maior durante a carga; a carga não a tocou.`,
          );
        }
      }
    }

    // ───── a marca de cada ficha carregada, pela função do banco. O hash enviado é o do ARQUIVO (o que o lock conferiu), nunca o lido
    // do banco depois da carga: se outra carga mexeu na ficha no intervalo, o banco, que lê o hash na linha travada, recusa (40001) e
    // este build não publica conteúdo que o seu lock não conferiu.
    const idsDasFichas = new Map(
      (
        await cliente.query<{ slug: string; id: string }>(
          `select o.slug, o.id from acervo.fonte o where o.tipo_texto = 'ficha' and o.slug = any($1::text[])`,
          [[...comRevisaoDeArquivo.keys()]],
        )
      ).rows.map((l) => [l.slug, l.id]),
    );
    const fichaPorSlug = new Map(fichas.map((f) => [f.ficha.slug, f.ficha]));
    for (const [slug, revisao] of comRevisaoDeArquivo) {
      const id = idsDasFichas.get(slug);
      const ficha = fichaPorSlug.get(slug);
      if (!id || !ficha) throw new ErroCarga(`ficha ${slug}: não está no banco depois da carga`);
      let estado: string | undefined;
      try {
        const r = await cliente.query<{ r: string }>(
          "select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, $3) as r",
          [id, hashDaFicha(ficha, itensDaFicha(ficha)), revisao],
        );
        estado = r.rows[0]?.r;
      } catch (erro) {
        if ((erro as { code?: string }).code !== "40001") throw erro;
        // O conteúdo da ficha mudou depois da carga deste build (outro build ou outra escrita): quem o mudou a marca.
        puladas.add(slug);
        resultado.marcasDeFicha.puladasPorRevisao++;
        escrever(
          `aviso: ficha ${slug}: o conteúdo mudou durante a carga; este build não a marcou.`,
        );
        continue;
      }
      if (estado === "marcada") resultado.marcasDeFicha.marcadas++;
      else if (estado === "inalterada") resultado.marcasDeFicha.inalteradas++;
      else if (estado === "pulada") resultado.marcasDeFicha.puladasPorRevisao++;
      else throw new ErroCarga(`ficha ${slug}: resposta inesperada da função de marca`);
    }

    // ───── as retiradas: só a MARCA sai, nunca a ficha. Um build MAIS ANTIGO que o banco não retira nada: ele poderia apagar a marca
    // de uma ficha que uma versão mais nova republicou. A idade é a maior `revisao` do lock contra a maior já gravada em qualquer marca
    // (o preparador dá a uma ficha que volta ao conjunto a revisão MAIOR que todas, então a republicação sempre passa o build antigo).
    if (lock.retiradas.length > 0) {
      const maiorNoBanco = Number(
        (
          await cliente.query(
            `select greatest(
                (select coalesce(max(revisao), 0) from acervo.publicacao_ia_ficha),
                (select coalesce(max(revisao), 0) from acervo.publicacao_ia_afirmacao))::int as n`,
          )
        ).rows[0].n,
      );
      const maiorDoLock = Math.max(0, ...Object.values(lock.arquivos).map((a) => a.revisao));
      if (maiorNoBanco > maiorDoLock) {
        escrever(
          `aviso: retiradas: o banco já tem a revisão ${maiorNoBanco} e este build traz até a ${maiorDoLock}; a carga não retirou nada.`,
        );
      } else {
        for (const slug of lock.retiradas) {
          const r = await cliente.query<{ n: number }>(
            "select acervo.retirar_publicacao_ia_ficha($1) as n",
            [slug],
          );
          resultado.marcasDeFicha.retiradas += Number(r.rows[0]?.n ?? 0);
        }
      }
    }

    // ───── as propostas e os Graus
    const fichasForaDoJogo = new Set([
      ...puladas,
      ...resultado.conflitos,
      ...resultado.recusadas,
      ...lock.retiradas,
    ]);
    const aCarregar = propostas.filter((p) => !citaFicha(p, fichasForaDoJogo));
    resultado.propostas.puladasPorFicha = propostas.length - aCarregar.length;
    const maiorRevisaoDeGrau = Number(
      (
        await cliente.query(
          "select coalesce(max(revisao), 0)::int as n from acervo.publicacao_ia_afirmacao",
        )
      ).rows[0].n,
    );
    if (aCarregar.length > 0 && maiorRevisaoDeGrau > revisaoDosGraus) {
      resultado.graus.puladosPorRevisao = true;
      escrever(
        `aviso: graus: o banco já tem a revisão ${maiorRevisaoDeGrau} e este build traz a ${revisaoDosGraus}; a carga não os tocou.`,
      );
    } else if (aCarregar.length > 0) {
      const p = await carregarPropostas(aCarregar, { cliente });
      resultado.propostas = {
        inseridas: p.inseridas,
        atualizadas: p.atualizadas,
        inalteradas: p.inalteradas,
        removidas: p.removidas,
        puladasPorFicha: resultado.propostas.puladasPorFicha,
        jaAprovadas: p.jaAprovadas.length,
      };
      const aprovadas = new Set(p.jaAprovadas);
      const jaMarcados = Number(
        (await cliente.query("select count(*)::int as n from acervo.publicacao_ia_afirmacao"))
          .rows[0].n,
      );
      let novos = 0;
      const falhas: string[] = [];
      for (const pr of aCarregar) {
        if (aprovadas.has(pr.afirmacao) || (pr.citacoes ?? []).length === 0) {
          resultado.graus.pulados++;
          continue;
        }
        const existe = await cliente.query(
          "select 1 from acervo.publicacao_ia_afirmacao where afirmacao_id = $1",
          [pr.afirmacao],
        );
        if ((existe.rowCount ?? 0) === 0) {
          if (jaMarcados + novos >= lock.teto_graus) {
            resultado.recusadas.push(`grau ${pr.afirmacao}`);
            escrever(`recusada: grau ${pr.afirmacao} (acima de teto_graus ${lock.teto_graus})`);
            continue;
          }
          novos++;
        }
        const h = await cliente.query<{ t: string; c: string }>(
          "select a.texto_hash as t, acervo.hash_citacoes(a.id) as c from acervo.afirmacao a where a.id = $1",
          [pr.afirmacao],
        );
        const l = h.rows[0];
        if (!l) {
          falhas.push(`${pr.afirmacao} (sem Afirmação)`);
          continue;
        }
        try {
          const r = await cliente.query<{ r: string }>(
            "select acervo.publicar_grau_revisado_por_ia($1, $2, $3, $4, $5) as r",
            [pr.afirmacao, l.t, pr.grau_proposto, l.c, revisaoDosGraus],
          );
          const estado = r.rows[0]?.r;
          if (estado === "marcada") resultado.graus.marcados++;
          else if (estado === "inalterada") resultado.graus.inalterados++;
          else resultado.graus.pulados++;
        } catch (erro) {
          // Só o código do banco e o id: nunca a mensagem nem o texto.
          falhas.push(`${pr.afirmacao} (${(erro as { code?: string }).code ?? "erro"})`);
        }
      }
      if (falhas.length > 0)
        throw new ErroCarga(
          `graus: ${falhas.length} recusado(s) pelo banco: ${falhas.slice(0, 30).join(", ")}`,
        );
    }
  } catch (erro) {
    if (erro instanceof ErroCarga || erro instanceof ErroPublicacaoIa) throw erro;
    if (erro instanceof ErroContrato) throw erro;
    throw sanitizarErroDeBanco(erro);
  } finally {
    await cliente.end().catch(() => {});
  }

  const f = resultado.fichas;
  const m = resultado.marcasDeFicha;
  const pr = resultado.propostas;
  const g = resultado.graus;
  escrever(
    `fichas: inseridas=${f.inseridas} atualizadas=${f.atualizadas} inalteradas=${f.inalteradas} removidas=${f.removidas} citacoes_soltas=${f.citacoesSoltas}`,
  );
  escrever(
    `marcas de ficha: marcadas=${m.marcadas} inalteradas=${m.inalteradas} puladas_por_revisao=${m.puladasPorRevisao} retiradas=${m.retiradas} conflitos=${resultado.conflitos.length} recusadas=${resultado.recusadas.length}`,
  );
  escrever(
    `propostas: inseridas=${pr.inseridas} atualizadas=${pr.atualizadas} inalteradas=${pr.inalteradas} removidas=${pr.removidas} puladas_por_ficha=${pr.puladasPorFicha} ja_aprovadas=${pr.jaAprovadas}`,
  );
  escrever(
    `graus: marcados=${g.marcados} inalterados=${g.inalterados} pulados=${g.pulados}${g.puladosPorRevisao ? " (pulados por revisao)" : ""}`,
  );
  escrever("nenhuma ficha é marcada como verificada por este passo");
  return resultado;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  carregarRevisadasIa().then(
    (r) => process.exit(r.conflitos.length > 0 || r.recusadas.length > 0 ? CODIGO_DE_RECUSA : 0),
    (erro: unknown) => {
      // Só erro nosso mostra texto (já é só id, slug e número); o resto vai só com código e classe.
      if (erro instanceof ErroCarga || erro instanceof ErroPublicacaoIa)
        console.error(erro.message);
      else if (erro instanceof ErroContrato) console.error(erro.message);
      else registrarErro("acervo-ia-load", erro);
      process.exit(1);
    },
  );
}
