import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONSENTIMENTO_CONFIRMADO_PELO_DONO,
  HASH_DO_CONSENTIMENTO,
  TEXTO_DE_CONSENTIMENTO_PROVISORIO,
  VERSAO_DO_CONSENTIMENTO,
} from "@/modules/assistente/texto-de-consentimento";

// Plano 04-18b (ASST-15, AD-01, AD-05, AD-09, T-04-46): o texto de consentimento do Assistente, PROVISÓRIO e marcado,
// com versão e hash do texto exato, e a lista FECHADA dos provisórios do dono em src/modules/assistente. A tela de aceite
// é do plano 04-27; este teste prende o TEXTO, não a tela. O aceite vale para a versão exata: mudar uma palavra do texto
// reprova aqui e a mensagem manda subir a versão (a mesma disciplina do aviso global, tests/unit/privacidade/aviso.test.ts).

const RAIZ = join(__dirname, "..", "..", "..");
const PASTA_DO_ASSISTENTE = join(RAIZ, "src", "modules", "assistente");
const FONTE_DO_TEXTO = readFileSync(join(PASTA_DO_ASSISTENTE, "texto-de-consentimento.ts"), "utf8");

/** O hash da versão provisorio-1: prende o texto exato que o Estudante lê. */
const HASH_GRAVADO = "c44a33822c4c96d2aff340e0f5efb3120240296705e173039374eddf9f7b1396";

/** sha256 de um texto, o mesmo cálculo do módulo (node:crypto, utf8). */
function sha256(texto: string): string {
  return createHash("sha256").update(texto, "utf8").digest("hex");
}

/** Todos os arquivos .ts e .tsx de src/modules/assistente, em profundidade. */
function arquivosDoModulo(): string[] {
  const andar = (pasta: string): string[] =>
    readdirSync(pasta).flatMap((nome) => {
      const caminho = join(pasta, nome);
      if (statSync(caminho).isDirectory()) return andar(caminho);
      return /\.tsx?$/.test(nome) ? [caminho] : [];
    });
  return andar(PASTA_DO_ASSISTENTE);
}

/** Constantes EXPORTADAS com PROVISORIO no nome, por arquivo de src/modules/assistente. */
const CONSTANTE_PROVISORIA =
  /^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]*PROVISORIO[A-Za-z0-9_$]*)/gm;

function provisoriosPorArquivo(): Record<string, string[]> {
  const achados: Record<string, string[]> = {};
  for (const caminho of arquivosDoModulo()) {
    const nomes = [...readFileSync(caminho, "utf8").matchAll(CONSTANTE_PROVISORIA)].map(
      (m) => m[1] as string,
    );
    if (nomes.length > 0) achados[caminho.slice(RAIZ.length + 1)] = nomes;
  }
  return achados;
}

describe("texto de consentimento: provisório e marcado (ASST-15, AD-01, AD-09, T-04-46)", () => {
  const texto = TEXTO_DE_CONSENTIMENTO_PROVISORIO;

  it("a constante de confirmação é false: mudá-la é decisão visível no diff", () => {
    expect(CONSENTIMENTO_CONFIRMADO_PELO_DONO).toBe(false);
  });

  it("a versão carrega a marca provisória e o nome da constante carrega PROVISORIO", () => {
    expect(VERSAO_DO_CONSENTIMENTO).toBe("provisorio-1");
    expect(Object.keys({ TEXTO_DE_CONSENTIMENTO_PROVISORIO })).toEqual([
      "TEXTO_DE_CONSENTIMENTO_PROVISORIO",
    ]);
    expect(FONTE_DO_TEXTO).toMatch(/TEXTO PROVISORIO\. A REDACAO FINAL E DO DONO/);
    expect(FONTE_DO_TEXTO).toMatch(/AD-01, AD-05, AD-09/);
  });

  it("o cabeçalho avisa que o painel do Admin lê a constante e não liga o Assistente enquanto for falsa", () => {
    expect(FONTE_DO_TEXTO).toContain("CONSENTIMENTO_CONFIRMADO_PELO_DONO");
    expect(FONTE_DO_TEXTO).toMatch(/não liga o Assistente enquanto ela for falsa/);
  });

  it("o Admin lê as perguntas e as respostas", () => {
    expect(texto).toMatch(/O Admin do centro pode ler as perguntas/);
    expect(texto).toMatch(/as respostas que você recebe/);
  });

  it("as perguntas vão a um provedor externo de IA, nomeado: a Cloudflare", () => {
    expect(texto).toMatch(/enviado à Cloudflare/);
    expect(texto).toMatch(/inteligência artificial/);
    expect(texto).toMatch(/externo/);
  });

  it("existe histórico das perguntas por 90 dias, e depois é apagado", () => {
    expect(texto).toMatch(/por 90 dias/);
    expect(texto).toMatch(/apagadas/);
  });

  it("a pergunta de risco à vida ou abuso não é guardada", () => {
    expect(texto).toMatch(/risco à vida ou abuso/);
    expect(texto).toMatch(/não guarda nada dessa pergunta/);
  });

  it("a pessoa pode ver e apagar o histórico e apagar a conta", () => {
    expect(texto).toMatch(/ver e apagar o seu histórico/);
    expect(texto).toMatch(/apagar a sua conta/);
  });

  it("o serviço gratuito pode ser encerrado pelo provedor", () => {
    expect(texto).toMatch(/gratuito/);
    expect(texto).toMatch(/encerrado/);
    expect(texto).toMatch(/pela Cloudflare/);
  });

  it("o único número do texto é 90, os dias do histórico", () => {
    expect([...texto.matchAll(/\d+/g)].map((m) => m[0])).toEqual(["90"]);
  });

  it("sem endereço de internet, e-mail, telefone com DDD, WhatsApp nem marca de contato", () => {
    expect(texto).not.toMatch(
      /https?:|www\.|\.com|\.br|\.org|@|\(\d{2}\)|\d{4,}|whatsapp|whats\b|zap/i,
    );
  });

  it("o arquivo importa só o node:crypto, nada de provedor, banco nem ambiente", () => {
    const importacoes = [
      ...FONTE_DO_TEXTO.matchAll(/^\s*import\b[^;]*?\bfrom\s+["']([^"']+)["']/gm),
    ].map((m) => m[1]);
    expect(importacoes).toEqual(["node:crypto"]);
  });

  it("o hash é o sha256 do texto exato e bate com o gravado no teste", () => {
    expect(HASH_DO_CONSENTIMENTO).toMatch(/^[0-9a-f]{64}$/);
    expect(HASH_DO_CONSENTIMENTO).toBe(sha256(TEXTO_DE_CONSENTIMENTO_PROVISORIO));
    expect(
      HASH_DO_CONSENTIMENTO,
      "O texto do consentimento mudou: suba VERSAO_DO_CONSENTIMENTO e troque o valor gravado neste teste.",
    ).toBe(HASH_GRAVADO);
  });
});

describe("lista fechada dos provisórios do dono em src/modules/assistente", () => {
  it("controle do instrumento: a varredura enxerga a constante exportada e ignora a interna e a função", () => {
    const amostra = [
      "const INTERNA_PROVISORIO = 1;",
      "export const NOVA_PROVISORIO = 2;",
      "export function FUNCAO_PROVISORIO() {}",
    ].join("\n");
    expect([...amostra.matchAll(CONSTANTE_PROVISORIA)].map((m) => m[1])).toEqual([
      "NOVA_PROVISORIO",
    ]);
  });

  it("as únicas constantes exportadas com PROVISORIO são o texto de crise e o de consentimento", () => {
    expect(provisoriosPorArquivo()).toEqual({
      [join("src", "modules", "assistente", "texto-de-crise.ts")]: ["TEXTO_DE_CRISE_PROVISORIO"],
      [join("src", "modules", "assistente", "texto-de-consentimento.ts")]: [
        "TEXTO_DE_CONSENTIMENTO_PROVISORIO",
      ],
    });
  });
});
