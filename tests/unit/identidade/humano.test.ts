import { describe, expect, it } from "vitest";
import {
  CAMPO_DA_ARMADILHA,
  CAMPO_DA_FICHA,
  conferirHumano,
  conferirHumanoDoFormulario,
  ESPERA_MINIMA_MS,
  emitirFicha,
  esperaMinimaMs,
  VALIDADE_MAXIMA_MS,
} from "@/lib/humano";

// Verificação de humano sem JavaScript e sem terceiro: campo-armadilha + ficha de tempo assinada no servidor (HMAC-SHA256). O módulo é puro:
// segredo e relógio entram por argumento. A razão da recusa existe SÓ para estes testes; nenhuma tela a mostra.

const SEGREDO = "segredo-de-teste-com-mais-de-trinta-e-dois-caracteres-0123456789";
const OUTRO = "outro-segredo-de-teste-com-mais-de-trinta-e-dois-caracteres-abc";
const T0 = 1_800_000_000_000;

const confere = (
  entrada: { armadilha: unknown; ficha: unknown },
  agora: number,
  escopo = "cadastro",
  segredo = SEGREDO,
) => conferirHumano(entrada, escopo, { agora, segredo, minimoMs: ESPERA_MINIMA_MS });

describe("verificação de humano (humano.ts)", () => {
  it("os padrões são 3 s de mínimo e 2 h de máximo", () => {
    expect(ESPERA_MINIMA_MS).toBe(3_000);
    expect(VALIDADE_MAXIMA_MS).toBe(2 * 60 * 60 * 1000);
  });

  it("ficha válida com a armadilha vazia passa", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: "", ficha }, T0 + 5_000)).toEqual({ ok: true });
  });

  it("armadilha ausente (campo nem enviado) também passa: só texto preenchido recusa", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: undefined, ficha }, T0 + 5_000)).toEqual({ ok: true });
    expect(confere({ armadilha: null, ficha }, T0 + 5_000)).toEqual({ ok: true });
  });

  it("armadilha preenchida recusa, mesmo com ficha válida", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: "http://spam.example", ficha }, T0 + 5_000)).toEqual({
      ok: false,
      razao: "armadilha",
    });
    expect(confere({ armadilha: " ", ficha }, T0 + 5_000)).toEqual({
      ok: false,
      razao: "armadilha",
    });
  });

  it("armadilha que não é texto (arquivo, objeto) recusa", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: new File(["x"], "x.txt"), ficha }, T0 + 5_000).ok).toBe(false);
    expect(confere({ armadilha: { a: 1 }, ficha }, T0 + 5_000).ok).toBe(false);
  });

  it("ficha ausente ou vazia recusa", () => {
    expect(confere({ armadilha: "", ficha: undefined }, T0)).toEqual({
      ok: false,
      razao: "sem-ficha",
    });
    expect(confere({ armadilha: "", ficha: "" }, T0)).toEqual({ ok: false, razao: "sem-ficha" });
    expect(confere({ armadilha: "", ficha: 42 }, T0)).toEqual({ ok: false, razao: "sem-ficha" });
  });

  it("ficha forjada recusa: lixo, assinatura trocada, instante adulterado, outro segredo, outro escopo", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    const [instante, assinatura] = ficha.split(".") as [string, string];
    const depois = T0 + 10_000;
    expect(confere({ armadilha: "", ficha: "lixo" }, depois).ok).toBe(false);
    expect(confere({ armadilha: "", ficha: `${instante}.${"0".repeat(64)}` }, depois).ok).toBe(
      false,
    );
    // Quem adultera o instante para parecer antigo/novo sem refazer a assinatura.
    expect(confere({ armadilha: "", ficha: `${T0 - 60_000}.${assinatura}` }, depois).ok).toBe(
      false,
    );
    expect(confere({ armadilha: "", ficha: `${instante}.${assinatura}x` }, depois).ok).toBe(false);
    expect(confere({ armadilha: "", ficha: `${instante}.${assinatura.slice(1)}` }, depois).ok).toBe(
      false,
    );
    expect(confere({ armadilha: "", ficha }, depois, "cadastro", OUTRO)).toEqual({
      ok: false,
      razao: "forjada",
    });
    expect(confere({ armadilha: "", ficha }, depois, "retorno")).toEqual({
      ok: false,
      razao: "forjada",
    });
  });

  it("ficha de ontem, refeita com o instante de agora sem a chave, recusa (forjada)", () => {
    const velha = emitirFicha("cadastro", { agora: T0 - 86_400_000, segredo: SEGREDO });
    const [, assinatura] = velha.split(".") as [string, string];
    expect(confere({ armadilha: "", ficha: `${T0 - 10_000}.${assinatura}` }, T0).ok).toBe(false);
  });

  it("ficha mais nova que o mínimo recusa; no instante do mínimo passa", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: "", ficha }, T0)).toEqual({ ok: false, razao: "cedo" });
    expect(confere({ armadilha: "", ficha }, T0 + ESPERA_MINIMA_MS - 1)).toEqual({
      ok: false,
      razao: "cedo",
    });
    expect(confere({ armadilha: "", ficha }, T0 + ESPERA_MINIMA_MS)).toEqual({ ok: true });
  });

  it("ficha do futuro (relógio) conta como cedo demais", () => {
    const ficha = emitirFicha("cadastro", { agora: T0 + 60_000, segredo: SEGREDO });
    expect(confere({ armadilha: "", ficha }, T0)).toEqual({ ok: false, razao: "cedo" });
  });

  it("ficha mais velha que o máximo recusa; no instante do máximo ainda passa", () => {
    const ficha = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(confere({ armadilha: "", ficha }, T0 + VALIDADE_MAXIMA_MS)).toEqual({ ok: true });
    expect(confere({ armadilha: "", ficha }, T0 + VALIDADE_MAXIMA_MS + 1)).toEqual({
      ok: false,
      razao: "vencida",
    });
  });

  it("a ficha é única por instante e por escopo", () => {
    const a = emitirFicha("cadastro", { agora: T0, segredo: SEGREDO });
    expect(emitirFicha("cadastro", { agora: T0, segredo: SEGREDO })).toBe(a);
    expect(emitirFicha("retorno", { agora: T0, segredo: SEGREDO })).not.toBe(a);
    expect(emitirFicha("cadastro", { agora: T0 + 1, segredo: SEGREDO })).not.toBe(a);
  });

  it("do FormData: lê os dois campos pelo nome e confere", () => {
    const ficha = emitirFicha("retorno", { agora: T0, segredo: SEGREDO });
    const bom = new FormData();
    bom.set(CAMPO_DA_ARMADILHA, "");
    bom.set(CAMPO_DA_FICHA, ficha);
    const opcoes = { agora: T0 + 5_000, segredo: SEGREDO, minimoMs: ESPERA_MINIMA_MS };
    expect(conferirHumanoDoFormulario(bom, "retorno", opcoes)).toEqual({ ok: true });
    const robo = new FormData();
    robo.set(CAMPO_DA_ARMADILHA, "preenchido");
    robo.set(CAMPO_DA_FICHA, ficha);
    expect(conferirHumanoDoFormulario(robo, "retorno", opcoes).ok).toBe(false);
    expect(conferirHumanoDoFormulario(new FormData(), "retorno", opcoes).ok).toBe(false);
  });
});

describe("o mínimo de espera só cai em ambiente de teste explícito", () => {
  it("sem variável nenhuma, o mínimo é o de produção", () => {
    expect(esperaMinimaMs({})).toBe(ESPERA_MINIMA_MS);
    expect(esperaMinimaMs({ NODE_ENV: "production" })).toBe(ESPERA_MINIMA_MS);
  });

  it("a variável de teste sozinha, sem o marcador do e2e, não reduz nada", () => {
    expect(esperaMinimaMs({ JNF_E2E_ESPERA_MINIMA_MS: "0" })).toBe(ESPERA_MINIMA_MS);
  });

  it("no e2e (JNF_E2E=1, sem Vercel, fora de produção) o mínimo reduz", () => {
    expect(esperaMinimaMs({ JNF_E2E: "1", JNF_E2E_ESPERA_MINIMA_MS: "0" })).toBe(0);
    expect(esperaMinimaMs({ JNF_E2E: "1", JNF_E2E_ESPERA_MINIMA_MS: "500" })).toBe(500);
    expect(
      esperaMinimaMs({ JNF_E2E: "1", NODE_ENV: "development", JNF_E2E_ESPERA_MINIMA_MS: "0" }),
    ).toBe(0);
  });

  it("em produção o mínimo NÃO cai, mesmo com as duas variáveis de teste presentes", () => {
    const teste = { JNF_E2E: "1", JNF_E2E_ESPERA_MINIMA_MS: "0" };
    expect(esperaMinimaMs({ ...teste, NODE_ENV: "production" })).toBe(ESPERA_MINIMA_MS);
    expect(esperaMinimaMs({ ...teste, VERCEL: "1" })).toBe(ESPERA_MINIMA_MS);
    expect(esperaMinimaMs({ ...teste, VERCEL_ENV: "production" })).toBe(ESPERA_MINIMA_MS);
  });

  it("nunca sobe acima do padrão e ignora valor que não é número inteiro", () => {
    const e2e = { JNF_E2E: "1" };
    expect(esperaMinimaMs({ ...e2e, JNF_E2E_ESPERA_MINIMA_MS: "999999" })).toBe(ESPERA_MINIMA_MS);
    for (const lixo of ["", "-1", "1.5", "abc", " 0"]) {
      expect(esperaMinimaMs({ ...e2e, JNF_E2E_ESPERA_MINIMA_MS: lixo }), lixo).toBe(
        ESPERA_MINIMA_MS,
      );
    }
  });
});
