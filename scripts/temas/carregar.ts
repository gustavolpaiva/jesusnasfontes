// Uma transação por Tema. Toda remoção é restrita ao tema_id; falha desfaz o Tema inteiro.
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { decidirAmbiente } from "../../src/db/decidir-ambiente";
import { transliterar } from "../../src/modules/mapa/transliteracao";
import { hashDaNota, hashDoGlossario, type NotaDoArquivo } from "../../src/modules/temas/esquema";
import { abrirCarga } from "../ingest/carregar-biblia";
import {
  conferirForma,
  type DadosTemas,
  ErroTemas,
  intervaloDe,
  lerTemas,
  raizDosArgumentos,
} from "./validar";

type OpcoesCarga = { cliente?: pg.Client; escrever?: (linha: string) => void };
type Alvo = {
  ficha: string | null;
  paragrafo: string | null;
  inicio: number | null;
  fim: number | null;
  textoId: string | null;
  trecho: string | null;
  idioma: string | null;
};

async function versiculosExistem(c: pg.Client, inicio: number, fim: number): Promise<boolean> {
  const r = await c.query("select id from acervo.versiculo where id = any($1::integer[])", [
    [...new Set([inicio, fim])],
  ]);
  return r.rows.length === new Set([inicio, fim]).size;
}

async function resolverAlvos(c: pg.Client, nota: NotaDoArquivo): Promise<Alvo[] | null> {
  const intervalo = intervaloDe(nota.versiculo);
  if (!(await versiculosExistem(c, intervalo.inicio, intervalo.fim))) return null;
  const alvos: Alvo[] = [];
  for (const citacao of nota.citacoes) {
    const alvo: Alvo = {
      ficha: null,
      paragrafo: null,
      inicio: null,
      fim: null,
      textoId: null,
      trecho: null,
      idioma: null,
    };
    if (citacao.alvo === "ficha") {
      alvo.ficha = `${citacao.ficha}/${citacao.item}`;
      if (
        (await c.query("select id from acervo.ficha_item where id = $1", [alvo.ficha])).rowCount !==
        1
      )
        return null;
      alvo.trecho = citacao.trecho;
      alvo.idioma = citacao.idioma;
    } else if (citacao.alvo === "paragrafo") {
      alvo.paragrafo = `${citacao.fonte}/${citacao.ref}`;
      if (
        (await c.query("select id from acervo.fonte_paragrafo where id = $1", [alvo.paragrafo]))
          .rowCount !== 1
      )
        return null;
      alvo.trecho = citacao.trecho;
      alvo.idioma = citacao.idioma;
    } else {
      const i = intervaloDe(citacao.referencia);
      if (!(await versiculosExistem(c, i.inicio, i.fim))) return null;
      alvo.inicio = i.inicio;
      alvo.fim = i.fim;
      alvo.textoId = `blivre-${citacao.edicao}`;
    }
    alvos.push(alvo);
  }
  return alvos;
}

/** Entrada programática e do comando; 0 = certo, 1 = erro, 3 = alvo ausente. */
export async function carregarTemas(
  entrada: DadosTemas,
  opcoes: OpcoesCarga = {},
): Promise<number> {
  const escrever = opcoes.escrever ?? console.log;
  let cliente: pg.Client | undefined;
  let codigo = 0;
  try {
    const dados = conferirForma(entrada);
    cliente = opcoes.cliente ?? (await abrirCarga());
    const c = cliente;
    for (const tema of dados.temas) {
      const arquivo = dados.arquivos.find((a) => a.tema === tema.id);
      const revisao = arquivo?.revisao ?? 1;
      const mensagens: string[] = [];
      await c.query("begin");
      try {
        await c.query("set local lock_timeout = '120s'");
        await c.query("select pg_advisory_xact_lock(hashtext('jnf-carga-temas'))");
        await c.query("set local lock_timeout = 0");
        const ambiente = await c.query<{ nome: string }>("select nome from acervo.ambiente");
        if (ambiente.rows.length !== 1 || !ambiente.rows[0])
          throw new ErroTemas("marcador de ambiente ausente");
        decidirAmbiente(ambiente.rows[0].nome, process.env.VERCEL_ENV);
        const atual = await c.query<{ revisao: number }>(
          "select revisao from conteudo.tema where id = $1 for update",
          [tema.id],
        );
        if (atual.rows[0] && atual.rows[0].revisao > revisao) {
          await c.query("commit");
          escrever(`pulado: ${tema.id}: revisão menor que a do banco`);
          continue;
        }
        const aptas: { nota: NotaDoArquivo; ordem: number; alvos: Alvo[] }[] = [];
        for (const [i, nota] of (arquivo?.notas ?? []).entries()) {
          if (nota.conferencia?.veredito !== "sustenta") {
            mensagens.push(`pendente: ${nota.id}`);
            continue;
          }
          if (hashDaNota(nota) !== nota.conferencia.hash)
            throw new ErroTemas(`o texto mudou depois da conferência: ${nota.id}`);
          const alvos = await resolverAlvos(c, nota);
          if (!alvos) {
            mensagens.push(`recusada: ${nota.id}: alvo ausente`);
            continue;
          }
          aptas.push({ nota, ordem: i + 1, alvos });
        }
        const glossario = arquivo?.glossario;
        let termos: NonNullable<typeof glossario>["termos"] = [];
        if (glossario?.conferencia?.veredito === "sustenta") {
          if (hashDoGlossario(glossario.termos) !== glossario.conferencia.hash)
            throw new ErroTemas(`o glossário mudou depois da conferência: ${tema.id}`);
          termos = glossario.termos;
        } else if (glossario) mensagens.push(`pendente: ${tema.id}: glossário`);

        await c.query(
          `insert into conteudo.tema (id, nome, resumo, revisao) values ($1, $2, $3, $4)
          on conflict (id) do update set nome = excluded.nome, resumo = excluded.resumo,
            revisao = excluded.revisao, atualizado_em = now()
          where (tema.nome, tema.resumo, tema.revisao) is distinct from (excluded.nome, excluded.resumo, excluded.revisao)`,
          [tema.id, tema.nome, tema.resumo, revisao],
        );
        await c.query("delete from conteudo.tema_estudo where tema_id = $1", [tema.id]);
        for (const [i, slug] of tema.estudos.entries()) {
          const estudo = await c.query<{ id: string }>(
            "select id from conteudo.estudo where slug = $1",
            [slug],
          );
          if (!estudo.rows[0]) throw new ErroTemas("Estudo do Tema inexistente no banco");
          await c.query(
            "insert into conteudo.tema_estudo (tema_id, ordem, estudo_id) values ($1, $2, $3)",
            [tema.id, i + 1, estudo.rows[0].id],
          );
        }
        await c.query("delete from conteudo.tema_termo where tema_id = $1", [tema.id]);
        for (const [i, termo] of termos.entries())
          await c.query(
            "insert into conteudo.tema_termo (tema_id, ordem, termo, definicao) values ($1, $2, $3, $4)",
            [tema.id, i + 1, termo.termo, termo.definicao],
          );

        // Libera as posições antes de trocar a ordem, sem violar UNIQUE(tema_id, ordem).
        // A faixa provisória é positiva e fica fora do teto de notas; só existe dentro da transação.
        await c.query("update conteudo.nota set ordem = ordem + 1000 where tema_id = $1", [
          tema.id,
        ]);
        await c.query(
          "delete from conteudo.nota where tema_id = $1 and not (id = any($2::text[]))",
          [tema.id, aptas.map((a) => a.nota.id)],
        );
        for (const { nota: n, ordem, alvos } of aptas) {
          const conferencia = n.conferencia;
          if (!conferencia || !arquivo) throw new ErroTemas("nota sem conferência");
          const intervalo = intervaloDe(n.versiculo);
          const gravada = await c.query(
            `insert into conteudo.nota
            (id, tema_id, tipo, versiculo_inicio, versiculo_fim, ordem, titulo, resumo, texto,
             termo, transliteracao, eco_lingua, eco_transliteracao, eco_glosa, testemunhos, grau,
             proposta_fornecedor, proposta_modelo, conferida_fornecedor, conferida_modelo, conferida_em, conteudo_hash)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22)
            on conflict (id) do update set tipo=excluded.tipo, versiculo_inicio=excluded.versiculo_inicio,
              versiculo_fim=excluded.versiculo_fim, ordem=excluded.ordem, titulo=excluded.titulo,
              resumo=excluded.resumo, texto=excluded.texto, termo=excluded.termo, transliteracao=excluded.transliteracao,
              eco_lingua=excluded.eco_lingua, eco_transliteracao=excluded.eco_transliteracao, eco_glosa=excluded.eco_glosa,
              testemunhos=excluded.testemunhos, grau=excluded.grau, proposta_fornecedor=excluded.proposta_fornecedor,
              proposta_modelo=excluded.proposta_modelo, conferida_fornecedor=excluded.conferida_fornecedor,
              conferida_modelo=excluded.conferida_modelo, conferida_em=excluded.conferida_em, conteudo_hash=excluded.conteudo_hash
            where nota.tema_id = excluded.tema_id returning id`,
            [
              n.id,
              tema.id,
              n.tipo,
              intervalo.inicio,
              intervalo.fim,
              ordem,
              n.titulo,
              n.resumo,
              n.texto,
              n.termo,
              n.termo === null ? null : transliterar(n.termo),
              n.eco?.lingua ?? null,
              n.eco?.transliteracao ?? null,
              n.eco?.glosa ?? null,
              JSON.stringify(n.testemunhos),
              n.grau,
              arquivo.proposta.fornecedor,
              arquivo.proposta.modelo,
              conferencia.fornecedor,
              conferencia.modelo,
              conferencia.data,
              conferencia.hash,
            ],
          );
          if (gravada.rowCount !== 1) throw new ErroTemas("id de nota já pertence a outro Tema");
          await c.query("delete from conteudo.nota_citacao where nota_id = $1", [n.id]);
          for (const [i, a] of alvos.entries())
            await c.query(
              `insert into conteudo.nota_citacao
            (nota_id, ordem, ficha_item_id, fonte_paragrafo_id, versiculo_inicio, versiculo_fim, texto_id, trecho, idioma)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [n.id, i + 1, a.ficha, a.paragrafo, a.inicio, a.fim, a.textoId, a.trecho, a.idioma],
            );
        }
        await c.query("commit");
        for (const linha of mensagens) escrever(linha);
        if (mensagens.some((l) => l.startsWith("recusada: "))) codigo = 3;
        escrever(
          `carregado: ${tema.id}: notas=${aptas.length} estudos=${tema.estudos.length} termos=${termos.length}`,
        );
      } catch (erro) {
        await c.query("rollback").catch(() => {});
        throw erro;
      }
    }
    return codigo;
  } catch (erro) {
    escrever(
      erro instanceof ErroTemas ? erro.message : "erro de banco ou ambiente na carga dos Temas",
    );
    return 1;
  } finally {
    if (cliente && !opcoes.cliente) await cliente.end().catch(() => {});
  }
}

export async function executarCarga(args: string[], escrever = console.log): Promise<number> {
  try {
    return await carregarTemas(await lerTemas(raizDosArgumentos(args)), { escrever });
  } catch (erro) {
    escrever(erro instanceof ErroTemas ? erro.message : "erro ao ler Temas");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  executarCarga(process.argv.slice(2)).then((codigo) => {
    process.exitCode = codigo;
  });
