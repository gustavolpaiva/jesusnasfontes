import { beforeEach, describe, expect, it, vi } from "vitest";

// A marca de "Informar um erro" só vale se a rota que ela gera abre: o mesmo critério da página de cada tipo (teto de versículos e texto
// na Passagem; ficha publicada; nó visível no Mapa). As leituras de banco são trocadas por dublês; o teto roda de verdade.

const lerTexto = vi.hoisted(() => vi.fn());
const lerFonte = vi.hoisted(() => vi.fn());
const lerFicha = vi.hoisted(() => vi.fn());
const entornoDoNo = vi.hoisted(() => vi.fn());
const registrarErro = vi.hoisted(() => vi.fn());

vi.mock("@/app/(estudante)/(leitura)/passagem/[ref]/leitura", async (original) => ({
  ...(await original<typeof import("@/app/(estudante)/(leitura)/passagem/[ref]/leitura")>()),
  lerTexto,
}));
vi.mock("@/modules/acervo/consultas", () => ({ lerFonte }));
vi.mock("@/modules/acervo/consultas-ficha", () => ({ lerFicha }));
vi.mock("@/modules/mapa/consultas", () => ({ entornoDoNo }));
vi.mock("@/lib/registro", () => ({ registrarErro }));

const { tituloSeAbre } = await import("@/modules/retornos/disponibilidade");
const { lerMarca } = await import("@/modules/retornos/marca");

const marca = (t: string) => {
  const m = lerMarca(t);
  if (!m) throw new Error(`marca inválida no teste: ${t}`);
  return m;
};

beforeEach(() => {
  vi.clearAllMocks();
  lerTexto.mockResolvedValue({ trechos: [] });
});

describe("Passagem", () => {
  it("dentro do teto e com texto: devolve a referência lida", async () => {
    expect(await tituloSeAbre(marca("passagem:mt-14.13-21"))).toBe("Mateus 14:13-21");
  });

  it("acima de 150 versículos: nulo, sem sequer ler o texto (a página responde 404)", async () => {
    expect(await tituloSeAbre(marca("passagem:mt-1.1-28.20"))).toBeNull();
    expect(lerTexto).not.toHaveBeenCalled();
  });

  it("no teto exato (150) abre; 151 não", async () => {
    // Mateus 5:1 a 9:5 = 48 + 34 + 29 + 34 + 5 = 150 versículos pela contagem da própria página; 9:6 faz 151.
    const { contarVersiculos } = await import("@/app/(estudante)/(leitura)/passagem/[ref]/leitura");
    expect(contarVersiculos(40005001, 40009005)).toBe(150);
    expect(contarVersiculos(40005001, 40009006)).toBe(151);
    expect(await tituloSeAbre(marca("passagem:mt-5.1-9.5"))).not.toBeNull();
    expect(await tituloSeAbre(marca("passagem:mt-5.1-9.6"))).toBeNull();
  });

  it("texto vazio ou falha de leitura: nulo", async () => {
    lerTexto.mockResolvedValue("vazio");
    expect(await tituloSeAbre(marca("passagem:mt-14.13-21"))).toBeNull();
    lerTexto.mockResolvedValue("erro");
    expect(await tituloSeAbre(marca("passagem:mt-14.13-21"))).toBeNull();
  });
});

describe("ficha e Mapa", () => {
  it("ficha: Fonte publicada ou ficha verificada devolve o título; nenhuma das duas, nulo", async () => {
    lerFonte.mockResolvedValue({ fonte: { titulo: "Obra integral" } });
    expect(await tituloSeAbre(marca("ficha:uma-obra"))).toBe("Obra integral");
    lerFonte.mockResolvedValue(null);
    lerFicha.mockResolvedValue({ titulo: "Obra em ficha" });
    expect(await tituloSeAbre(marca("ficha:uma-obra"))).toBe("Obra em ficha");
    lerFicha.mockResolvedValue(null);
    expect(await tituloSeAbre(marca("ficha:uma-obra"))).toBeNull();
  });

  it("Mapa: nó visível devolve o nome; nulo (inexistente ou Tema escondido), nulo", async () => {
    entornoDoNo.mockResolvedValue({ nome: "Jesus" });
    expect(await tituloSeAbre(marca("mapa:pessoa/jesus"))).toBe("Jesus");
    expect(entornoDoNo).toHaveBeenCalledWith({ tipo: "pessoa", id: "jesus", ate: 0 });
    entornoDoNo.mockResolvedValue(null);
    expect(await tituloSeAbre(marca("mapa:tema/escondido"))).toBeNull();
  });

  it("falha de leitura não lança: nulo e registro só do contexto", async () => {
    entornoDoNo.mockRejectedValue(new Error("banco caiu"));
    expect(await tituloSeAbre(marca("mapa:pessoa/jesus"))).toBeNull();
    expect(registrarErro).toHaveBeenCalledWith("retorno-marca-mapa", expect.any(Error));
  });
});
