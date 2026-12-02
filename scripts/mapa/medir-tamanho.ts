// Uso: pnpm -C <produto> exec tsx scripts/mapa/medir-tamanho.ts (nenhuma entrada nova no package.json,
// para planos da mesma onda não dividirem o arquivo). Mede o tamanho do Mapa (MAPA-11 acompanha; o
// orçamento é da D-09, plano 03-70).
//
// Conta bytes, não conteúdo: cada número sai de uma consulta ao catálogo e à coluna; o que se imprime são
// rótulos (nome de tabela, de índice) e bytes. Nenhum texto de Fonte, nenhum rótulo de Tema, nenhuma
// credencial (a URL vem do ambiente, por nome, e nunca aparece em mensagem).
//
// O que é medido, tudo pelo papel de carga (host direto, como o carregador):
//   1. cada tabela `acervo.mapa_*`: `pg_total_relation_size` (heap, índices, TOAST);
//   2. a coluna gerada de busca `acervo.texto_versiculo.tsv_mapa` (0040): os bytes do vetor nas linhas que o
//      guardam (`sum(pg_column_size(...))`) e o índice GIN `texto_versiculo_tsv_mapa_gin`;
//   3. o TOTAL do Mapa = (1) + (2), comparado ao orçamento declarado da D-09 (o Mapa inteiro cabe em 100 MB
//      no Neon, plano gratuito de 0,5 GB). Estourou: o comando sai 1 imprimindo a linha do orçamento; o
//      comando não aprova nada sozinho — medir não é decidir.
// Os dados de disco (`du` de `data/mapa-derivados`, `data/mapa-ia` e o `.git` do produto) são medidos fora
// daqui, no relatório do ensaio: este comando só olha o banco.

import { pathToFileURL } from "node:url";
import pg from "pg";
import { AmbienteRecusado, decidirAmbiente } from "../../src/db/decidir-ambiente";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { urlDoPapel } from "../../src/db/url";
import { registrarErro } from "../../src/lib/registro";

/** Erro nosso, com texto fixo (nunca dado de consulta): pode ir ao terminal. */
export class ErroDeMedicao extends Error {
  override name = "ErroDeMedicao";
}

/** O orçamento da D-09: o Mapa inteiro cabe em 100 MB no Neon (plano gratuito de 0,5 GB). */
export const ORCAMENTO_DO_MAPA_BYTES = 100 * 1024 * 1024;

export type TabelaMedida = { nome: string; bytes: number };

export type MedicaoDoMapa = {
  ambiente: "dev" | "producao";
  /** Cada tabela `acervo.mapa_*` pelo catálogo, em ordem de nome. */
  tabelas: TabelaMedida[];
  totalTabelas: number;
  /** A coluna gerada de busca: bytes do vetor nas linhas que o guardam e o índice GIN. */
  busca: { versiculosComVetor: number; bytesDaColuna: number; bytesDoIndice: number };
  /** Tabelas + coluna + índice: o Mapa inteiro. */
  totalDoMapa: number;
  orcamento: number;
  estourou: boolean;
};

const numero = (v: string | number | undefined): number => Number(v ?? 0);

/** Mede o tamanho do Mapa. A conexão vem aberta (papel de carga, host direto). */
export async function medirTamanho(carga: pg.Client): Promise<MedicaoDoMapa> {
  const marcador = await carga.query<{ nome: string }>("select nome from acervo.ambiente");
  const ambiente = marcador.rows.length === 1 ? marcador.rows[0]?.nome : undefined;
  if (ambiente !== "dev" && ambiente !== "producao")
    throw new ErroDeMedicao(
      "marcador de ambiente ausente ou desconhecido no banco: rode as migrações",
    );
  decidirAmbiente(ambiente, process.env.VERCEL_ENV);

  const r = await carga.query<{ nome: string; bytes: string }>(
    `select c.relname as nome, pg_total_relation_size(c.oid)::bigint as bytes
       from pg_class c
      where c.relnamespace = 'acervo'::regnamespace and c.relkind = 'r' and c.relname like 'mapa_%'
      order by c.relname`,
  );
  const tabelas = r.rows.map((l) => ({ nome: l.nome, bytes: numero(l.bytes) }));

  // A coluna gerada de busca (0040): o vetor só tem conteúdo nas linhas buscáveis (3.779 versículos da edição
  // exibida), mas as demais também guardam bytes (o vetor vazio). Os bytes somam TODAS as linhas, para o total
  // nunca ficar abaixo do real perto do teto; só a contagem separa as linhas com vetor. O índice GIN é medido
  // à parte porque mora fora do heap da tabela.
  const coluna = await carga.query<{ n: string; bytes: string }>(
    `select (count(*) filter (where tsv_mapa <> ''::tsvector))::int as n,
            coalesce(sum(pg_column_size(tsv_mapa)), 0)::bigint as bytes
       from acervo.texto_versiculo`,
  );
  const indice = await carga.query<{ bytes: string }>(
    `select pg_total_relation_size('acervo.texto_versiculo_tsv_mapa_gin')::bigint as bytes`,
  );

  const totalTabelas = tabelas.reduce((soma, t) => soma + t.bytes, 0);
  const bytesDaColuna = numero(coluna.rows[0]?.bytes);
  const bytesDoIndice = numero(indice.rows[0]?.bytes);
  const totalDoMapa = totalTabelas + bytesDaColuna + bytesDoIndice;
  return {
    ambiente,
    tabelas,
    totalTabelas,
    busca: {
      versiculosComVetor: numero(coluna.rows[0]?.n),
      bytesDaColuna,
      bytesDoIndice,
    },
    totalDoMapa,
    orcamento: ORCAMENTO_DO_MAPA_BYTES,
    estourou: totalDoMapa > ORCAMENTO_DO_MAPA_BYTES,
  };
}

/** As linhas do comando, na ordem: só rótulos e bytes. */
export function renderizarMedicao(m: MedicaoDoMapa): string[] {
  const linhas = [`TAMANHO_MAPA data=${new Date().toISOString()} ambiente=${m.ambiente}`];
  for (const t of m.tabelas) linhas.push(`TABELA mapa ${t.nome} bytes=${t.bytes}`);
  linhas.push(
    `TABELAS_MAPA_TOTAL bytes=${m.totalTabelas}`,
    `COLUNA_BUSCA tsv_mapa versiculos_com_vetor=${m.busca.versiculosComVetor} bytes=${m.busca.bytesDaColuna}`,
    `INDICE_BUSCA texto_versiculo_tsv_mapa_gin bytes=${m.busca.bytesDoIndice}`,
    `TOTAL_MAPA bytes=${m.totalDoMapa} orcamento_d09_bytes=${m.orcamento} razao=${(m.totalDoMapa / m.orcamento).toFixed(4)}`,
  );
  if (m.estourou)
    linhas.push("ORCAMENTO_ESTOURADO o Mapa inteiro passou do orçamento de 100 MB (D-09)");
  return linhas;
}

async function principal(): Promise<number> {
  const carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  try {
    await carga.connect();
  } catch (erro) {
    await carga.end().catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
  try {
    const medicao = await medirTamanho(carga);
    for (const linha of renderizarMedicao(medicao)) console.log(linha);
    return medicao.estourou ? 1 : 0;
  } finally {
    await carga.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().then(
    (codigo) => process.exit(codigo),
    (erro: unknown) => {
      // Só erro nosso mostra texto; o resto vai só com código e classe (a URL do banco é segredo).
      if (erro instanceof ErroDeMedicao || erro instanceof AmbienteRecusado)
        console.error(erro.message);
      else registrarErro("mapa-medir-tamanho", erro);
      process.exit(1);
    },
  );
}
