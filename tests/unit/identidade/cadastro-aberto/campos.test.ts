import { describe, expect, it } from "vitest";
import {
  chaveDoCadastroPorEmail,
  chaveDoCadastroPorRede,
  LIMITES_DO_CADASTRO,
  lerEmailDoCadastro,
} from "@/modules/identidade/cadastro-aberto/campos";
import {
  MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA,
  PROVISORIOS_DO_DONO,
  TEXTO_DO_CADASTRO_ABERTO_PROVISORIO,
} from "@/modules/identidade/cadastro-aberto/textos";
import { chaveDe, LIMITES } from "@/modules/identidade/limite";

// Plano 06-33, tarefa 1 (ABRE-06, ABRE-07; AD6-14, AD6-23). Endereços fictícios.

describe("limites e chaves do cadastro", () => {
  it("os quatro números do AD6-14", () => {
    expect(LIMITES_DO_CADASTRO.redePorDia).toEqual({ maximo: 3, janela: 86_400 });
    expect(LIMITES_DO_CADASTRO.emailPorJanela).toEqual({ maximo: 3, janela: 600 });
    expect(LIMITES_DO_CADASTRO.contasPorDia).toBe(50);
    expect(LIMITES_DO_CADASTRO.fila).toBe(200);
    expect(LIMITES_DO_CADASTRO.emailPorJanela).toEqual({
      maximo: LIMITES.pedidoPorEmail.maximo,
      janela: LIMITES.pedidoPorEmail.janela,
    });
  });

  it("prefixos próprios; controle negativo: diferem das chaves da entrada para o mesmo valor", () => {
    expect(chaveDoCadastroPorRede("10.0.0.1")).toMatch(/^cadastro-ip:[0-9a-f]{32}$/);
    expect(chaveDoCadastroPorEmail("a@exemplo.invalid")).toMatch(/^cadastro-email:[0-9a-f]{32}$/);
    expect(chaveDoCadastroPorRede("10.0.0.1")).not.toBe(chaveDe("pedido-ip", "10.0.0.1"));
    expect(chaveDoCadastroPorEmail("a@exemplo.invalid")).not.toBe(
      chaveDe("pedido-email", "a@exemplo.invalid"),
    );
  });

  it("a chave não guarda o valor em claro", () => {
    expect(chaveDoCadastroPorRede("10.0.0.1")).not.toContain("10.0.0.1");
    expect(chaveDoCadastroPorEmail("a@exemplo.invalid")).not.toContain("exemplo");
  });
});

describe("lerEmailDoCadastro", () => {
  it("controle positivo: normaliza como normalizarEmail", () => {
    expect(lerEmailDoCadastro("  Pessoa@Exemplo.INVALID ")).toEqual({
      ok: true,
      email: "pessoa@exemplo.invalid",
    });
  });
  it.each(["", "   ", undefined, null, 42])("vazio: %j", (v) => {
    expect(lerEmailDoCadastro(v)).toEqual({ ok: false, erro: "vazio" });
  });
  it.each(["sem-arroba", "a@", "@b.invalid", "a b@exemplo.invalid"])("malformado: %j", (v) => {
    expect(lerEmailDoCadastro(v)).toEqual({ ok: false, erro: "malformado" });
  });
});

describe("textos do cadastro", () => {
  it("a mensagem única não varia com o estado: nenhuma palavra que o revele", () => {
    for (const proibida of ["já", "existe", "limite", "fila", "cadastrado", "tente"]) {
      expect(MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA.toLowerCase()).not.toContain(proibida);
    }
    expect(MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA.length).toBeGreaterThan(10);
  });
  it("os dois textos estão em PROVISORIOS_DO_DONO, com o valor da constante", () => {
    const porNome = new Map(PROVISORIOS_DO_DONO.map((p) => [p.constante, p.valor]));
    expect(porNome.get("TEXTO_DO_CADASTRO_ABERTO_PROVISORIO")).toBe(
      TEXTO_DO_CADASTRO_ABERTO_PROVISORIO,
    );
    expect(porNome.get("MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA")).toBe(
      MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA,
    );
  });
  it("o texto do cadastro não revela estado de conta nem de teto", () => {
    expect(TEXTO_DO_CADASTRO_ABERTO_PROVISORIO.toLowerCase()).not.toMatch(/limite|fila cheia/);
  });
});
