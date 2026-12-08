// Plano 05-05: situação da Proposta de fonte, DERIVADA da decisão (PROP-05; AD5-02).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROTULO_DA_SITUACAO,
  SITUACOES,
  situacaoDaProposta,
} from "@/modules/propostas-de-fonte/situacao";

describe("situacaoDaProposta: derivada da decisão, nunca inventada (PROP-05, AD5-02)", () => {
  it("sem decisão, a Proposta está pendente", () => {
    expect(situacaoDaProposta(null)).toBe("pendente");
  });

  it("a decisão aprovada vira aprovada; a recusada vira recusada", () => {
    expect(situacaoDaProposta("aprovada")).toBe("aprovada");
    expect(situacaoDaProposta("recusada")).toBe("recusada");
  });

  it.each([
    ["texto qualquer", "outra"],
    ["texto vazio", ""],
    ["número", 0],
    ["booleano", true],
    ["indefinido", undefined],
  ])("valor fora da lista (%s) lança erro de texto fixo, sem repetir o valor", (_nome, valor) => {
    const chamar = () => situacaoDaProposta(valor as never);
    expect(chamar).toThrow();
    let mensagem = "";
    try {
      chamar();
    } catch (e) {
      mensagem = e instanceof Error ? e.message : String(e);
    }
    expect(mensagem.trim().length).toBeGreaterThan(0);
    // String("") é vazia e toda string a contém: a contenção só se confere para valor com texto.
    if (String(valor).length > 0) {
      expect(mensagem).not.toContain(String(valor));
    }
  });

  it("o texto do erro é FIXO: todo valor fora da lista produz a mesma mensagem", () => {
    const mensagens = ["outra", "", 0, true, undefined].map((v) => {
      try {
        situacaoDaProposta(v as never);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      return "(não lançou)";
    });
    expect(new Set(mensagens).size).toBe(1);
    expect(mensagens[0]).not.toBe("(não lançou)");
  });
});

describe("SITUACOES e ROTULO_DA_SITUACAO (PROP-05)", () => {
  it("SITUACOES lista as três, na ordem pendente, aprovada, recusada", () => {
    expect([...SITUACOES]).toEqual(["pendente", "aprovada", "recusada"]);
  });

  it("os rótulos são exatamente Pendente, Aprovada e Recusada, sem outro", () => {
    expect(Object.keys(ROTULO_DA_SITUACAO).sort()).toEqual(["aprovada", "pendente", "recusada"]);
    expect(ROTULO_DA_SITUACAO.pendente).toBe("Pendente");
    expect(ROTULO_DA_SITUACAO.aprovada).toBe("Aprovada");
    expect(ROTULO_DA_SITUACAO.recusada).toBe("Recusada");
  });
});

describe("o módulo é puro (sem banco, sem relógio, sem React)", () => {
  it("nenhuma linha de import do arquivo toca banco, relógio, arquivo ou React", () => {
    const fonte = readFileSync(
      join(process.cwd(), "src/modules/propostas-de-fonte/situacao.ts"),
      "utf8",
    );
    const proibidos =
      /react|drizzle|postgres|\bpg\b|dayjs|luxon|date-fns|node:fs|node:os|performance|Intl/i;
    const linhas = fonte.split("\n").filter((l) => /^\s*import\b/.test(l));
    for (const l of linhas) {
      expect(proibidos.test(l), l).toBe(false);
    }
  });
});
