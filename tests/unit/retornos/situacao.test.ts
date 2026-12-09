// Plano 06-03: situação do Retorno, DERIVADA da decisão (RET-01, RET-06; AD6-07).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SELOS, SITUACOES, situacaoDoRetorno } from "@/modules/retornos/situacao";

describe("situacaoDoRetorno: derivada da decisão, nunca inventada (RET-01, AD6-07)", () => {
  it("sem decisão, o retorno está pendente", () => {
    expect(situacaoDoRetorno(null)).toBe("pendente");
  });

  it("a decisão acatado vira acatado; a recusado vira recusado", () => {
    expect(situacaoDoRetorno("acatado")).toBe("acatado");
    expect(situacaoDoRetorno("recusado")).toBe("recusado");
  });

  it.each([
    ["texto qualquer", "outra"],
    ["texto vazio", ""],
    ["número", 0],
    ["booleano", true],
    ["indefinido", undefined],
  ])("valor fora da lista (%s) lança erro de texto fixo, sem repetir o valor", (_nome, valor) => {
    const chamar = () => situacaoDoRetorno(valor as never);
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
        situacaoDoRetorno(v as never);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      return "(não lançou)";
    });
    expect(new Set(mensagens).size).toBe(1);
    expect(mensagens[0]).not.toBe("(não lançou)");
  });
});

describe("SITUACOES e SELOS: uma tabela única de rótulo e ícone por situação (UI-SPEC Tela 2)", () => {
  it("SITUACOES lista as três, na ordem pendente, acatado, recusado", () => {
    expect([...SITUACOES]).toEqual(["pendente", "acatado", "recusado"]);
  });

  it("SELOS cobre exatamente as três situações, nenhuma a mais", () => {
    expect(Object.keys(SELOS).sort()).toEqual([...SITUACOES].sort());
  });

  it("os rótulos são exatamente Pendente, Acatado e Recusado", () => {
    expect(SELOS.pendente.rotulo).toBe("Pendente");
    expect(SELOS.acatado.rotulo).toBe("Acatado");
    expect(SELOS.recusado.rotulo).toBe("Recusado");
  });

  it("os ícones são os do UI-SPEC (clock, circle-check, circle-x) e distintos entre si", () => {
    expect(SELOS.pendente.icone).toBe("clock");
    expect(SELOS.acatado.icone).toBe("circle-check");
    expect(SELOS.recusado.icone).toBe("circle-x");
    expect(new Set(Object.values(SELOS).map((s) => s.icone)).size).toBe(3);
  });

  it("rótulo e ícone são distintos por situação: a palavra nunca fica sozinha na tabela", () => {
    expect(new Set(Object.values(SELOS).map((s) => s.rotulo)).size).toBe(3);
    for (const selo of Object.values(SELOS)) {
      expect(selo.rotulo.trim().length).toBeGreaterThan(0);
      expect(selo.icone.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("o módulo é puro (sem banco, sem relógio, sem React)", () => {
  it("nenhuma linha de import do arquivo toca banco, relógio, arquivo ou React", () => {
    const fonte = readFileSync(join(process.cwd(), "src/modules/retornos/situacao.ts"), "utf8");
    const proibidos =
      /react|drizzle|postgres|\bpg\b|dayjs|luxon|date-fns|node:fs|node:os|performance|Intl/i;
    const linhas = fonte.split("\n").filter((l) => /^\s*import\b/.test(l));
    for (const l of linhas) {
      expect(proibidos.test(l), l).toBe(false);
    }
  });
});
