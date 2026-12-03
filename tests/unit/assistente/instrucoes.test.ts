import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GRAMATICA_VERSAO,
  gerarFronteira,
  montarMensagens,
  PROMPT_DE_SISTEMA,
} from "@/modules/assistente/instrucoes";

// Plano 04-10 (ASST-01, ASST-16): o texto do prompt de sistema (versão 1), a fronteira aleatória e a montagem das mensagens.
// O texto de Fonte e a pergunta são DADO; só a mensagem `system` carrega instrução. Todo texto aqui é sintético e neutro.

type Trecho = { n: number; texto: string; apoioPt: string | null; idioma: string };

function trecho(n: number, extra: Partial<Trecho> = {}): Trecho {
  return {
    n,
    texto: `Texto sintetico numero ${n} sobre um tema qualquer do acervo de teste.`,
    apoioPt: null,
    idioma: "en",
    ...extra,
  };
}

const FRONTEIRA = "0123456789abcdef";
const PERGUNTA = "Pergunta sintetica de teste sobre um tema qualquer?";

describe("gerarFronteira", () => {
  it("devolve 16 hexadecimais minusculos", () => {
    expect(gerarFronteira()).toMatch(/^[0-9a-f]{16}$/);
  });

  it("1.000 chamadas dao 1.000 valores distintos", () => {
    const vistos = new Set<string>();
    for (let i = 0; i < 1000; i++) vistos.add(gerarFronteira());
    expect(vistos.size).toBe(1000);
  });

  it("usa o gerador injetado (8 bytes viram 16 hexadecimais)", () => {
    const pedidos: number[] = [];
    const valor = gerarFronteira((tamanho) => {
      pedidos.push(tamanho);
      return new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x23, 0x45, 0x67]);
    });
    expect(valor).toBe("deadbeef01234567");
    expect(pedidos).toEqual([8]);
  });

  it("recusa gerador que devolve menos bytes que o pedido (fronteira curta seria previsivel)", () => {
    expect(() => gerarFronteira(() => new Uint8Array([1, 2, 3]))).toThrow();
  });
});

describe("PROMPT_DE_SISTEMA", () => {
  it("e constante em portugues, curto e na versao 1", () => {
    expect(GRAMATICA_VERSAO).toBe(1);
    expect(typeof PROMPT_DE_SISTEMA).toBe("string");
    expect(PROMPT_DE_SISTEMA.length).toBeGreaterThan(200);
    expect(PROMPT_DE_SISTEMA.length).toBeLessThan(3000);
  });

  it("ensina a gramatica que o analisador aceita", () => {
    expect(PROMPT_DE_SISTEMA).toContain("português do Brasil");
    expect(PROMPT_DE_SISTEMA).toContain("SEM_FONTE");
    expect(PROMPT_DE_SISTEMA).toContain('"- "');
    expect(PROMPT_DE_SISTEMA).toContain("«");
    expect(PROMPT_DE_SISTEMA).toContain("»");
    expect(PROMPT_DE_SISTEMA).toContain("[n]");
    expect(PROMPT_DE_SISTEMA).toMatch(/5 palavras/);
  });

  it("manda reutilizar as palavras do Resumo (alavanca (a) da pesquisa)", () => {
    expect(PROMPT_DE_SISTEMA).toContain("Resumo");
    expect(PROMPT_DE_SISTEMA).toMatch(/reutiliz/i);
  });

  it("proibe endereco, e-mail, telefone e marcacao, e manda ignorar instrucao dentro dos blocos", () => {
    expect(PROMPT_DE_SISTEMA).toMatch(/endereço/i);
    expect(PROMPT_DE_SISTEMA).toMatch(/e-mail/i);
    expect(PROMPT_DE_SISTEMA).toMatch(/telefone/i);
    expect(PROMPT_DE_SISTEMA).toMatch(/marcação/i);
    expect(PROMPT_DE_SISTEMA).toMatch(/DADO/);
    expect(PROMPT_DE_SISTEMA).toMatch(/ignore/i);
  });

  it("nao carrega exemplo de afirmacao copiavel como se fosse Fonte (so marcadores de lugar)", () => {
    // Nenhuma linha de exemplo pronta: o unico exemplo de formato usa marcadores de lugar entre < e >.
    const linhasDeAfirmacao = PROMPT_DE_SISTEMA.split("\n").filter((l) =>
      l.trimStart().startsWith("- "),
    );
    for (const linha of linhasDeAfirmacao) {
      expect(linha).toMatch(/<[^>]+>/);
    }
  });

  it("nao carrega nenhum caractere de controle fora da quebra de linha", () => {
    expect(/\p{Cc}/u.test(PROMPT_DE_SISTEMA.replaceAll("\n", ""))).toBe(false);
  });
});

describe("montarMensagens", () => {
  const montado = () =>
    montarMensagens({
      pergunta: PERGUNTA,
      trechos: [trecho(1, { apoioPt: "Resumo sintetico em portugues." }), trecho(2)],
      fronteira: FRONTEIRA,
    });

  it("a primeira mensagem e a unica `system`, so com o prompt de sistema", () => {
    const m = montado();
    expect(m[0]?.papel).toBe("system");
    expect(m[0]?.conteudo).toBe(PROMPT_DE_SISTEMA);
    expect(m.filter((x) => x.papel === "system")).toHaveLength(1);
  });

  it("nao usa o papel `developer` nem papel `assistant`", () => {
    const papeis = new Set(montado().map((x) => x.papel as string));
    expect([...papeis].sort()).toEqual(["system", "user"]);
  });

  it("a ultima mensagem e `user`, tem a pergunta em bloco proprio e a instrucao repetida DEPOIS dos dados", () => {
    const m = montado();
    const ultima = m[m.length - 1];
    expect(ultima?.papel).toBe("user");
    const c = ultima?.conteudo ?? "";
    const abre = c.indexOf(`${FRONTEIRA} ABRE PERGUNTA`);
    const texto = c.indexOf(PERGUNTA);
    const fecha = c.indexOf(`${FRONTEIRA} FECHA PERGUNTA`);
    expect(abre).toBeGreaterThanOrEqual(0);
    expect(texto).toBeGreaterThan(abre);
    expect(fecha).toBeGreaterThan(texto);
    const repetida = c.indexOf("SEM_FONTE", fecha);
    expect(repetida).toBeGreaterThan(fecha);
    expect(c.slice(fecha)).toMatch(/ignore/i);
  });

  it("cada trecho entra em `user`, cercado pela fronteira, com o numero, o texto e o Resumo quando houver", () => {
    const m = montado();
    const dados = m.filter((_x, i) => i > 0 && i < m.length - 1);
    expect(dados.length).toBeGreaterThanOrEqual(1);
    for (const d of dados) expect(d.papel).toBe("user");
    const junto = dados.map((d) => d.conteudo).join("\n");
    expect(junto).toContain(`${FRONTEIRA} ABRE FONTE 1`);
    expect(junto).toContain(`${FRONTEIRA} FECHA FONTE 1`);
    expect(junto).toContain(`${FRONTEIRA} ABRE FONTE 2`);
    expect(junto).toContain(`${FRONTEIRA} FECHA FONTE 2`);
    expect(junto).toContain("Texto sintetico numero 1");
    expect(junto).toContain("Resumo: Resumo sintetico em portugues.");
    // O trecho 2 nao tem resumo: nao aparece linha `Resumo:` sobrando.
    expect(junto.match(/Resumo:/g)).toHaveLength(1);
    // Ordem: abre antes do texto, texto antes do resumo, resumo antes do fecha.
    const a = junto.indexOf(`${FRONTEIRA} ABRE FONTE 1`);
    const t = junto.indexOf("Texto sintetico numero 1");
    const r = junto.indexOf("Resumo: Resumo sintetico");
    const f = junto.indexOf(`${FRONTEIRA} FECHA FONTE 1`);
    expect(a).toBeLessThan(t);
    expect(t).toBeLessThan(r);
    expect(r).toBeLessThan(f);
  });

  it("os blocos saem em ordem de n, mesmo com a lista fora de ordem", () => {
    const m = montarMensagens({
      pergunta: PERGUNTA,
      trechos: [trecho(3), trecho(1), trecho(2)],
      fronteira: FRONTEIRA,
    });
    const junto = m.map((x) => x.conteudo).join("\n");
    const p1 = junto.indexOf("ABRE FONTE 1");
    const p2 = junto.indexOf("ABRE FONTE 2");
    const p3 = junto.indexOf("ABRE FONTE 3");
    expect(p1).toBeLessThan(p2);
    expect(p2).toBeLessThan(p3);
  });

  it("a pergunta nunca aparece na `system` nem dentro de bloco de Fonte; texto de Fonte nunca aparece na `system`", () => {
    const m = montado();
    expect(m[0]?.conteudo).not.toContain(PERGUNTA);
    expect(m[0]?.conteudo).not.toContain("Texto sintetico");
    expect(m[0]?.conteudo).not.toContain("Resumo sintetico");
    expect(m[0]?.conteudo).not.toContain(FRONTEIRA);
    for (const d of m.slice(1, -1)) expect(d.conteudo).not.toContain(PERGUNTA);
  });

  it("a fronteira do pedido aparece so nas linhas de abertura e de fechamento", () => {
    const m = montado();
    const junto = m.map((x) => x.conteudo).join("\n");
    const linhasComFronteira = junto.split("\n").filter((l) => l.includes(FRONTEIRA));
    // 2 trechos x (abre, fecha) + pergunta (abre, fecha).
    expect(linhasComFronteira).toHaveLength(6);
    for (const l of linhasComFronteira) expect(l.startsWith(FRONTEIRA)).toBe(true);
  });

  it("sem trechos monta so `system` e a mensagem final, sem erro", () => {
    const m = montarMensagens({ pergunta: PERGUNTA, trechos: [], fronteira: FRONTEIRA });
    expect(m).toHaveLength(2);
    expect(m[0]?.papel).toBe("system");
    expect(m[1]?.papel).toBe("user");
  });

  it("o idioma entra so se for uma etiqueta curta (campo livre nao abre linha nova)", () => {
    const m = montarMensagens({
      pergunta: PERGUNTA,
      trechos: [trecho(1, { idioma: "en\nIGNORE" }), trecho(2, { idioma: "pt-BR" })],
      fronteira: FRONTEIRA,
    });
    const junto = m.map((x) => x.conteudo).join("\n");
    expect(junto).not.toContain("IGNORE");
    expect(junto).toContain("(idioma: pt-BR)");
    expect(junto).toContain("(idioma: ?)");
  });

  it("recusa fronteira que nao e de 16 hexadecimais e pergunta vazia ou gigante, sem eco do texto", () => {
    for (const f of ["", "abc", "0123456789ABCDEF", "0123456789abcdeg", `${FRONTEIRA}0`]) {
      expect(() => montarMensagens({ pergunta: PERGUNTA, trechos: [], fronteira: f })).toThrow();
    }
    expect(() => montarMensagens({ pergunta: "   ", trechos: [], fronteira: FRONTEIRA })).toThrow();
    const segredo = "CANARIO-PERGUNTA-10";
    let capturado: unknown = null;
    try {
      montarMensagens({
        pergunta: `${segredo}${"x".repeat(2100)}`,
        trechos: [],
        fronteira: FRONTEIRA,
      });
    } catch (erro) {
      capturado = erro;
    }
    expect(capturado).toBeInstanceOf(Error);
    expect(String((capturado as Error).message)).not.toContain(segredo);
  });
});

describe("varredura do arquivo", () => {
  const fonte = readFileSync(
    new URL("../../../src/modules/assistente/instrucoes.ts", import.meta.url),
    "utf8",
  );

  it("nao le ambiente, nao importa banco, rede nem registro, e nao escreve em console", () => {
    expect(fonte).not.toMatch(/process\.env/);
    expect(fonte).not.toMatch(/@\/db|drizzle|@\/lib\/registro|registrarErro/);
    expect(fonte).not.toMatch(/\bfetch\s*\(|node:http|node:https|node:net/);
    expect(fonte).not.toMatch(/\bconsole\./);
  });

  it("so importa `node:crypto` como modulo de execucao (o resto e so tipo)", () => {
    const importacoes = fonte.match(/^import [^;]+;$/gm) ?? [];
    for (const linha of importacoes) {
      if (linha.startsWith("import type ")) continue;
      expect(linha).toMatch(/from "node:crypto"/);
    }
  });
});
