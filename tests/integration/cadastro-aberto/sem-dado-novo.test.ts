import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { bootstrapPapeis } from "../../../scripts/db/bootstrap-papeis";
import { executarMigracoes } from "../../../scripts/db/migrar";
import { urlDoPapel } from "../../../src/db/url";
import { VERSAO_AVISO } from "../../../src/modules/privacidade/aviso";
import {
  type BancoDeExecucao,
  criarBancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { CHAVE_DA_TRAVA_DE_PAPEIS } from "../../support/trava-de-papeis";

// Plano 06-40, parte 2 (ABRE-09; AD6-16, AD6-41; regra 20; T-06-75, T-06-76): a fase 6 não guarda dado novo de terceiro fora do aviso vigente.
// Dois bancos descartáveis SÓ deste arquivo (nunca Neon, nunca cofre): um migrado até a 0057 (o fim da fase anterior, montado aqui com as
// migrações 0000 a 0057 do repositório) e outro até a última. As colunas novas de `privado` e `admin` são a diferença; têm de ser EXATAMENTE a
// lista fixada abaixo (comparação de conjuntos, nas duas direções), nenhuma sai do banco, nenhuma tem nome de nome, telefone, IP, campanha ou
// origem de marketing, e `origem` só existe no convite (valores `admin` e `aberto`) e no retorno (valor `formulario`), lida do catálogo.
// `admin.tentativa` (limite) segue com as MESMAS colunas: só o resumo, nunca o endereço nem o e-mail em claro. O texto do aviso tem o MESMO
// sha256 do commit base `2ec4907` e `VERSAO_AVISO` o mesmo valor.
//
// INSTRUMENTO VALIDADO: `violacoes` é uma função pura sobre o catálogo lido; o caso feliz exige lista VAZIA e cada mutante exige a violação
// certa: (a) uma coluna `telefone` criada numa transação desfeita · (b) uma lista fixada com um item a menos · (c) a restrição de `origem` do
// convite alargada com um valor de marketing · (d) um caractere do aviso trocado muda o sha256. Depois de desfeita, a (a) volta a ficar limpa.

const emNeon = () => inject("alvoBanco") === "neon";

// sha256 de `src/modules/privacidade/aviso.ts` VIGENTE. DECLARADO (10/12/2026): o dono aprovou por escrito ("libere a frase já, aprovado"; revisão
// jurídica feita por ele) a frase do crédito público opcional a quem propôs uma Fonte, publicada como 3º parágrafo da seção "guardamos"; a versão
// do aviso subiu de "1" para "2" e `MUDANCAS_DO_AVISO` ganhou a entrada "2". O sha256 do commit base 2ec4907 era
// 62b5e4dbaa6f73abd391449e0022c6ea053ac73856e7b0facf6e6982d8e18f70 (versão "1"). Qualquer outra mudança no aviso volta a reprovar aqui, e
// vale nova decisão do dono. Comando: shasum -a 256 src/modules/privacidade/aviso.ts
const SHA256_DO_AVISO_BASE = "f7e572c23fd8fb2311f8d886cb008625c6bfbfb34ea529ed409043a1f0ba1ce4";
const VERSAO_DO_AVISO_BASE = "2";
const CAMINHO_DO_AVISO = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "modules",
  "privacidade",
  "aviso.ts",
);
const PASTA_DE_MIGRACOES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "db",
  "migrations",
);

// As colunas novas de `privado` e `admin` desde a 0057 (migrações 0058 a 0065), uma por linha: esquema.tabela.coluna.
const COLUNAS_NOVAS = [
  // 0058: o retorno do Estudante (privado)
  "privado.retorno.alvo",
  "privado.retorno.chave_de_duplicata",
  "privado.retorno.criado_em",
  "privado.retorno.estudante_id",
  "privado.retorno.id",
  "privado.retorno.origem",
  "privado.retorno.referencia",
  "privado.retorno.texto",
  "privado.retorno.tipo",
  // 0059: a decisão do Admin sobre o retorno
  "admin.decisao_de_retorno.decidido_em",
  "admin.decisao_de_retorno.decisao",
  "admin.decisao_de_retorno.motivo",
  "admin.decisao_de_retorno.por",
  "admin.decisao_de_retorno.retorno_id",
  // 0061: a chave do cadastro aberto e o histórico de quem a mexeu
  "admin.cadastro_aberto_config.aberto",
  "admin.cadastro_aberto_config.alterado_em",
  "admin.cadastro_aberto_config.id",
  "admin.cadastro_aberto_config.por",
  "admin.cadastro_aberto_config.texto_juridico_liberado",
  "admin.cadastro_aberto_historico.aberto",
  "admin.cadastro_aberto_historico.em",
  "admin.cadastro_aberto_historico.id",
  "admin.cadastro_aberto_historico.por",
  "admin.cadastro_aberto_historico.referencia_da_ordem",
  // 0062: as cinco colunas do convite (origem e moderação)
  "admin.convite.moderacao",
  "admin.convite.moderado_em",
  "admin.convite.moderado_por",
  "admin.convite.motivo_moderacao",
  "admin.convite.origem",
  // 0065: o crédito opcional a quem propôs uma Fonte. DECLARADO: `privado.credito_de_proposta.nome` é dado pessoal novo (o nome que a própria
  // pessoa escolhe), guardado SÓ quando ela marca a opção e publicado por ESCOLHA dela; some com a retirada do crédito e com a conta (on delete
  // cascade). Não é nome de cadastro nem de terceiro. A frase do aviso sobre isso foi PUBLICADA em 10/12/2026 por decisão do dono
  // (aviso versão "2"; ver o sha256 vigente acima). Além da tabela, a 0065 marca a ficha: `admin.tarefa_de_ficha`
  // ganha a marca `de_proposta` e a ligação `fonte_id` (identificadores internos, nenhum dado de pessoa). A 0064 (teto diário) não cria coluna.
  "privado.credito_de_proposta.criada_em",
  "privado.credito_de_proposta.estudante_id",
  "privado.credito_de_proposta.nome",
  "privado.credito_de_proposta.proposta_id",
  "admin.tarefa_de_ficha.de_proposta",
  "admin.tarefa_de_ficha.fonte_id",
].sort();

/** Radicais proibidos em coluna nova: nome de pessoa, telefone, rede, campanha e origem de marketing. `origem` é tratada à parte. */
const PROIBIDO = /(^|_)(nome|name|telefone|phone|celular|ip|campanha|utm|origem_marketing)(_|$)/;
/**
 * Exceção EXATA ao radical proibido, decidida pelo dono (10/12/2026: crédito opcional com nome escolhido). Só esta coluna, pelo nome
 * completo; qualquer outra coluna nova com radical de nome continua reprovando (controle negativo (e)).
 */
const NOME_DE_PESSOA_DECLARADO = new Set(["privado.credito_de_proposta.nome"]);
const RADICAL_ORIGEM = /(^|_)origem(_|$)/;
/** As únicas colunas com o radical `origem` e os únicos valores que a restrição de cada uma aceita. */
const ORIGENS_PERMITIDAS: Record<string, { restricao: string; valores: string[] }> = {
  "admin.convite.origem": { restricao: "convite_origem_valida", valores: ["admin", "aberto"] },
  "privado.retorno.origem": { restricao: "retorno_origem_valida", valores: ["formulario"] },
};

type Catalogo = {
  colunas: string[]; // esquema.tabela.coluna de `privado` e `admin`
  restricoes: Record<string, string[]>; // coluna de origem -> valores literais da restrição
};

async function lerCatalogo(c: pg.Client): Promise<Catalogo> {
  const r = await c.query<{ nome: string }>(
    `select table_schema || '.' || table_name || '.' || column_name as nome
       from information_schema.columns where table_schema in ('privado', 'admin') order by 1`,
  );
  const restricoes: Record<string, string[]> = {};
  for (const [coluna, { restricao }] of Object.entries(ORIGENS_PERMITIDAS)) {
    const [esquema, tabela] = coluna.split(".");
    const d = await c.query<{ def: string }>(
      `select pg_get_constraintdef(k.oid) as def from pg_constraint k
         where k.conrelid = to_regclass($1) and k.conname = $2`,
      [`${esquema}.${tabela}`, restricao],
    );
    restricoes[coluna] = [...(d.rows[0]?.def ?? "").matchAll(/'([^']+)'/g)]
      .map((m) => m[1] as string)
      .sort();
  }
  return { colunas: r.rows.map((x) => x.nome), restricoes };
}

/** A medição inteira como lista de violações em frases. Vazia = nenhum dado novo fora da lista fixada. */
function violacoes(base: Catalogo, atual: Catalogo, fixada: string[]): string[] {
  const v: string[] = [];
  const antes = new Set(base.colunas);
  const agora = new Set(atual.colunas);
  const novas = atual.colunas.filter((c) => !antes.has(c)).sort();
  const fixa = new Set(fixada);
  for (const c of novas) if (!fixa.has(c)) v.push(`coluna nova fora da lista fixada: ${c}`);
  for (const c of fixada)
    if (!new Set(novas).has(c)) v.push(`coluna da lista fixada ausente: ${c}`);
  for (const c of base.colunas) if (!agora.has(c)) v.push(`coluna que existia sumiu: ${c}`);
  for (const c of novas) {
    const nome = c.split(".")[2] as string;
    if (PROIBIDO.test(nome) && !NOME_DE_PESSOA_DECLARADO.has(c)) {
      v.push(`coluna nova com nome proibido: ${c}`);
    }
    if (RADICAL_ORIGEM.test(nome) && !(c in ORIGENS_PERMITIDAS)) {
      v.push(`coluna nova com radical de origem fora da lista permitida: ${c}`);
    }
  }
  for (const [coluna, { valores }] of Object.entries(ORIGENS_PERMITIDAS)) {
    const lidos = atual.restricoes[coluna] ?? [];
    if (JSON.stringify(lidos) !== JSON.stringify([...valores].sort())) {
      v.push(
        `restrição de ${coluna} aceita ${JSON.stringify(lidos)}, esperava ${JSON.stringify([...valores].sort())}`,
      );
    }
  }
  // O limite de tentativas guarda só o resumo: as colunas são as mesmas e nenhuma tem nome proibido.
  const tentativa = (cat: Catalogo) =>
    cat.colunas.filter((c) => c.startsWith("admin.tentativa.")).sort();
  if (JSON.stringify(tentativa(base)) !== JSON.stringify(tentativa(atual))) {
    v.push(`admin.tentativa mudou de colunas: ${tentativa(base)} -> ${tentativa(atual)}`);
  }
  for (const c of tentativa(atual)) {
    if (PROIBIDO.test(c.split(".")[2] as string)) v.push(`admin.tentativa com nome proibido: ${c}`);
  }
  if (tentativa(atual).length === 0) v.push("controle positivo: admin.tentativa não foi lida");
  return v;
}

const sha256 = (texto: string | Buffer) => createHash("sha256").update(texto).digest("hex");

describe.skipIf(emNeon())(
  "cadastro aberto: nenhum dado novo de terceiro e o aviso intocado (06-40)",
  () => {
    let atualBanco: BancoDeExecucao | undefined;
    let baseBanco: BancoDeExecucao | undefined;
    let dono: pg.Client;
    let base: Catalogo;
    let atual: Catalogo;

    beforeAll(async () => {
      const preparado = await criarBancoPreparado();
      atualBanco = preparado.banco;
      const env = preparado.env;

      // Banco migrado SÓ até a 0057: cópia das migrações 0000 a 0057 do repositório numa pasta temporária, o mesmo executor, o mesmo bootstrap
      // (mesmas senhas já gravadas nos papéis do cluster, sob a mesma trava de papéis, então nada muda para os outros arquivos).
      const pasta = mkdtempSync(join(tmpdir(), "jnf-migracoes-ate-0057-"));
      mkdirSync(pasta, { recursive: true });
      const ate57 = readdirSync(PASTA_DE_MIGRACOES)
        .filter((n) => /^\d{4}_.+\.sql$/.test(n) && Number(n.slice(0, 4)) <= 57)
        .sort();
      expect(ate57.at(-1)?.startsWith("0057_")).toBe(true);
      for (const n of ate57) copyFileSync(join(PASTA_DE_MIGRACOES, n), join(pasta, n));

      baseBanco = await criarBancoDeExecucao();
      const env2 = { ...env, NEON_DATABASE: baseBanco.nome, DATABASE_URL_OWNER: baseBanco.url };
      const trava = new pg.Client({
        connectionString: new URL("/postgres", baseBanco.url).toString(),
      });
      await trava.connect();
      try {
        await trava.query("select pg_advisory_lock(hashtext($1))", [CHAVE_DA_TRAVA_DE_PAPEIS]);
        await bootstrapPapeis(baseBanco.url, {
          app: env.JNF_APP_PASSWORD as string,
          migra: env.JNF_MIGRA_PASSWORD as string,
          carga: env.JNF_CARGA_PASSWORD as string,
          assistente: env.JNF_ASSISTENTE_PASSWORD as string,
        });
      } finally {
        await trava.end();
      }
      await executarMigracoes({
        url: urlDoPapel("migra", { agrupada: false }, env2),
        ambiente: "dev",
        pasta,
        aviso: () => {},
      });

      const noBase = new pg.Client({ connectionString: baseBanco.url });
      await noBase.connect();
      try {
        base = await lerCatalogo(noBase);
      } finally {
        await noBase.end();
      }
      dono = new pg.Client({ connectionString: atualBanco.url });
      await dono.connect();
      atual = await lerCatalogo(dono);
    }, 240_000);

    afterAll(async () => {
      await dono?.end().catch(() => {});
      if (atualBanco) await removerBancoDeExecucao(atualBanco.nome);
      if (baseBanco) await removerBancoDeExecucao(baseBanco.nome);
    });

    it("controle positivo: o banco da 0057 não tem as tabelas da fase e o atual tem (os dois lados foram lidos)", () => {
      expect(base.colunas.length).toBeGreaterThan(50);
      expect(base.colunas.some((c) => c.startsWith("privado.retorno."))).toBe(false);
      expect(base.colunas).not.toContain("admin.convite.origem");
      expect(atual.colunas).toContain("admin.convite.origem");
      expect(atual.colunas).toContain("privado.retorno.texto");
    });

    it("as colunas novas de privado e admin são exatamente a lista fixada, sem nome de dado pessoal novo", () => {
      expect(violacoes(base, atual, COLUNAS_NOVAS)).toEqual([]);
      const novas = atual.colunas.filter((c) => !new Set(base.colunas).has(c)).sort();
      expect(novas).toEqual(COLUNAS_NOVAS);
    });

    it("o texto do aviso tem o sha256 vigente declarado (decisão do dono, 10/12/2026) e a versão é a 2 (regra 20)", () => {
      expect(sha256(readFileSync(CAMINHO_DO_AVISO))).toBe(SHA256_DO_AVISO_BASE);
      expect(VERSAO_AVISO).toBe(VERSAO_DO_AVISO_BASE);
    });

    it("controle negativo (a): uma coluna telefone numa transação desfeita faz a medição reprovar, e desfeita volta a passar", async () => {
      await dono.query("begin");
      let comColuna: string[] = [];
      try {
        await dono.query("alter table privado.retorno add column telefone text");
        comColuna = violacoes(base, await lerCatalogo(dono), COLUNAS_NOVAS);
      } finally {
        await dono.query("rollback");
      }
      expect(
        comColuna.some((f) => f === "coluna nova fora da lista fixada: privado.retorno.telefone"),
      ).toBe(true);
      expect(
        comColuna.some((f) => f === "coluna nova com nome proibido: privado.retorno.telefone"),
      ).toBe(true);
      expect(violacoes(base, await lerCatalogo(dono), COLUNAS_NOVAS)).toEqual([]);
    });

    it("controle negativo (b): lista fixada com um item a menos faz a medição reprovar", () => {
      const menos = COLUNAS_NOVAS.filter((c) => c !== "admin.convite.motivo_moderacao");
      expect(menos.length).toBe(COLUNAS_NOVAS.length - 1);
      expect(violacoes(base, atual, menos)).toContain(
        "coluna nova fora da lista fixada: admin.convite.motivo_moderacao",
      );
    });

    it("controle negativo (e): a exceção do crédito é exata; outra coluna nova `nome` continua reprovando", async () => {
      await dono.query("begin");
      let achados: string[] = [];
      try {
        await dono.query("alter table privado.retorno add column nome text");
        achados = violacoes(base, await lerCatalogo(dono), [
          ...COLUNAS_NOVAS,
          "privado.retorno.nome",
        ]);
      } finally {
        await dono.query("rollback");
      }
      expect(achados).toContain("coluna nova com nome proibido: privado.retorno.nome");
      expect(achados.some((f) => f.includes("credito_de_proposta.nome"))).toBe(false);
    });

    it("controle negativo (c): alargar a restrição de origem do convite com um valor de marketing faz a medição reprovar", async () => {
      await dono.query("begin");
      let achados: string[] = [];
      try {
        await dono.query("alter table admin.convite drop constraint convite_origem_valida");
        await dono.query(
          "alter table admin.convite add constraint convite_origem_valida check (origem in ('admin', 'aberto', 'campanha'))",
        );
        achados = violacoes(base, await lerCatalogo(dono), COLUNAS_NOVAS);
      } finally {
        await dono.query("rollback");
      }
      expect(achados.some((f) => f.startsWith("restrição de admin.convite.origem aceita"))).toBe(
        true,
      );
      expect(violacoes(base, await lerCatalogo(dono), COLUNAS_NOVAS)).toEqual([]);
    });

    it("controle negativo (d): trocar um caractere do texto do aviso muda o sha256", () => {
      const texto = readFileSync(CAMINHO_DO_AVISO);
      expect(sha256(texto)).toBe(SHA256_DO_AVISO_BASE);
      const alterado = Buffer.from(texto);
      alterado[100] = alterado[100] === 0x61 ? 0x62 : 0x61;
      expect(sha256(alterado)).not.toBe(SHA256_DO_AVISO_BASE);
    });
  },
);
