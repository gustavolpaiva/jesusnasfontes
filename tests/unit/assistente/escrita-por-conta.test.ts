import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CODIGO_CONTA_INEXISTENTE,
  ErroDeContaInexistente,
  ehContaInexistente,
  exigirConta,
} from "@/modules/assistente/conta-existente";

// Correção pós-Codex (ALTA) dos planos 04-21a, 04-21b e 04-22 (ASST-14, PRIV-03): toda escrita do Assistente que carrega o id de uma conta
// chama `exigirConta` no começo da PRÓPRIA transação (a trava da remoção e a recusa de conta inexistente). O INVENTÁRIO abaixo é a lista
// fechada das escritas; arquivo novo que escreva nessas tabelas sem estar aqui, ou escrita sem a chamada antes dela, reprova. O banco (gatilhos
// da 0053 nas duas tabelas do livro) é a rede de proteção; a prova por execução é `tests/integration/assistente/conta-removida.test.ts`.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const lerTexto = (relativo: string) => readFileSync(path.join(RAIZ, relativo), "utf8");

function arquivosTs(pasta: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(path.join(RAIZ, pasta), { withFileTypes: true })) {
    const relativo = `${pasta}/${e.name}`;
    if (e.isDirectory()) saida.push(...arquivosTs(relativo));
    else if (/\.(ts|tsx)$/.test(e.name)) saida.push(relativo);
  }
  return saida;
}

const TABELAS_POR_CONTA =
  /insert\s+into\s+(acervo\.assistente_uso_estudante_dia|acervo\.assistente_recusa|privado\.assistente_pergunta|privado\.assistente_consentimento)\b/g;

// Arquivo -> as tabelas que ele escreve (o que a leitura do inventário prometeu: três arquivos, quatro tabelas).
const INVENTARIO: Record<string, string[]> = {
  "src/modules/assistente/livro-de-cota.ts": [
    "acervo.assistente_recusa",
    "acervo.assistente_uso_estudante_dia",
  ],
  "src/modules/assistente/historico.ts": ["privado.assistente_pergunta"],
  "src/modules/assistente/consentimento-assistente.ts": ["privado.assistente_consentimento"],
};

describe("inventário das escritas do Assistente por id de conta", () => {
  const achados = new Map<string, string[]>();
  for (const arquivo of arquivosTs("src")) {
    const texto = lerTexto(arquivo);
    const tabelas = [...texto.matchAll(TABELAS_POR_CONTA)].map((m) => m[1] as string);
    if (tabelas.length > 0) achados.set(arquivo, [...new Set(tabelas)].sort());
  }

  it("só os arquivos do inventário escrevem nessas quatro tabelas (arquivo novo precisa entrar aqui e chamar exigirConta)", () => {
    const esperado = Object.fromEntries(
      Object.entries(INVENTARIO).map(([a, t]) => [a, [...t].sort()]),
    );
    expect(Object.fromEntries(achados)).toEqual(esperado);
  });

  it("em cada arquivo, TODA escrita é precedida de `exigirConta(` na mesma transação (depois do último `porta(`)", () => {
    for (const arquivo of Object.keys(INVENTARIO)) {
      const texto = lerTexto(arquivo);
      const inserts = [...texto.matchAll(TABELAS_POR_CONTA)].map((m) => m.index as number);
      expect(inserts.length, arquivo).toBeGreaterThan(0);
      for (const i of inserts) {
        const antes = texto.slice(0, i);
        const chamada = antes.lastIndexOf("exigirConta(");
        const abertura = Math.max(
          antes.lastIndexOf("porta("),
          antes.lastIndexOf("porta(estudanteId"),
        );
        expect(chamada, `${arquivo}: escrita sem exigirConta antes`).toBeGreaterThan(-1);
        expect(chamada, `${arquivo}: exigirConta fora da transação da escrita`).toBeGreaterThan(
          abertura,
        );
      }
    }
  });

  it("nenhuma outra escrita (update/upsert) por id de conta nessas tabelas fora do inventário", () => {
    for (const arquivo of arquivosTs("src")) {
      if (arquivo in INVENTARIO) continue;
      const texto = lerTexto(arquivo);
      expect(texto, arquivo).not.toMatch(
        /update\s+(acervo\.assistente_uso_estudante_dia|acervo\.assistente_recusa|privado\.assistente_pergunta|privado\.assistente_consentimento)\b/,
      );
    }
  });
});

describe("a trava e o código são os da remoção e os da migração 0053", () => {
  it("a função do banco toma a MESMA trava de `travarProgresso` (o texto `jnf-progresso:` e o hash)", () => {
    const migracao = lerTexto("db/migrations/0053_assistente_escrita_exige_conta.sql");
    const consultas = lerTexto("src/modules/trilhas/consultas.ts");
    const cifrao = "$"; // o texto procurado é o do código-fonte: `hashtextextended(${`jnf-progresso:${estudanteId}`}, 0)`
    expect(consultas).toContain(
      `hashtextextended(${cifrao}{\`jnf-progresso:${cifrao}{estudanteId}\`}, 0)`,
    );
    expect(migracao).toContain(
      "pg_advisory_xact_lock(hashtextextended('jnf-progresso:' || p_estudante_id::text, 0))",
    );
  });

  it("o código do erro é o mesmo no SQL e no TypeScript, e a mensagem do banco não traz valor", () => {
    const migracao = lerTexto("db/migrations/0053_assistente_escrita_exige_conta.sql");
    expect(migracao).toContain(`errcode = '${CODIGO_CONTA_INEXISTENTE}'`);
    expect(migracao).toContain("raise exception 'conta inexistente'");
  });

  it("`removerConta` ainda pede a trava de progresso ANTES da linha do usuário (a ordem que a função repete)", () => {
    const texto = lerTexto("src/modules/privacidade/remover-conta.ts");
    expect(texto.indexOf("travarProgresso(tx, estudanteId)")).toBeGreaterThan(-1);
    expect(texto.indexOf("travarProgresso(tx, estudanteId)")).toBeLessThan(
      texto.indexOf('.for("update")'),
    );
  });
});

describe("exigirConta: erro tipado e de texto fixo", () => {
  const ID = "00000000-0000-4000-8000-00000000abcd";
  const falhaCom = (codigo: string | undefined, comCausa = false) => {
    const erro = Object.assign(new Error("falha na camada de banco"), { code: codigo });
    return comCausa ? Object.assign(new Error("embrulho"), { cause: erro }) : erro;
  };
  const txQueFalha = (erro: unknown) => ({ execute: async () => Promise.reject(erro) }) as never;
  const txQuePassa = () => ({ execute: async () => ({ rows: [] }) }) as never;

  it("o código JN404 (direto ou na cadeia de causas) vira ErroDeContaInexistente, sem o id", async () => {
    for (const comCausa of [false, true]) {
      const erro = await exigirConta(
        txQueFalha(falhaCom(CODIGO_CONTA_INEXISTENTE, comCausa)),
        ID,
      ).then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(erro).toBeInstanceOf(ErroDeContaInexistente);
      expect(`${erro?.name} ${erro?.message}`).not.toContain(ID);
      expect(erro?.message).toBe("conta inexistente");
      expect(erro).not.toHaveProperty("cause");
    }
  });

  it("outro erro do banco sobe como veio (não se confunde com conta inexistente) e conta que existe passa", async () => {
    const outro = falhaCom("23505");
    await expect(exigirConta(txQueFalha(outro), ID)).rejects.toBe(outro);
    await expect(exigirConta(txQueFalha(falhaCom(undefined)), ID)).rejects.not.toBeInstanceOf(
      ErroDeContaInexistente,
    );
    await expect(exigirConta(txQuePassa(), ID)).resolves.toBeUndefined();
  });

  it("`ehContaInexistente` reconhece o erro tipado e o código, e nada mais", () => {
    expect(ehContaInexistente(new ErroDeContaInexistente())).toBe(true);
    expect(ehContaInexistente(falhaCom(CODIGO_CONTA_INEXISTENTE))).toBe(true);
    expect(ehContaInexistente(falhaCom("23503"))).toBe(false);
    expect(ehContaInexistente(null)).toBe(false);
    expect(ehContaInexistente(new Error("conta inexistente"))).toBe(false);
  });
});
