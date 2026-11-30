import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import {
  contagensDaFila,
  filaDeRevisao,
  fraseDaDiscordancia,
  lerEstadoDoFiltro,
  lerLimiteDaFila,
  lerPrecisaoDosTemas,
  lerTipoDoFiltro,
  POR_VEZ_DA_FILA,
  painelDaFila,
  referenciaDaPassagem,
} from "@/modules/mapa/consultas-revisao";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoPreparado,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { CENARIOS, ELEMENTOS } from "../../support/mapa-semente";
import { semearMapaDeTeste, semearTexto } from "../../support/preparar-banco";
import { type CasoDeSessao, criarSessaoDeTeste } from "../../support/sessao-admin-banco";

// Fase 03, plano 46 (MAPA-09, D-05, D-15; T-03-65): a fila de revisão LIDA pelo Admin com segundo fator. A leitura passa pela porta
// `comAdmin` sobre o pool real do aplicativo, num banco descartável local com a semente única do Mapa (plano 35) mais linhas só
// deste arquivo (chaves `fila-*`). Dado sintético: nenhum nome de pessoa, nenhuma data de negócio.

const emNeon = () => inject("alvoBanco") === "neon";

const MT_14_13 = 40014013;
const MT_14_21 = 40014021;
const MC_6_30 = 41006030;
const MC_6_44 = 41006044;
const LC_9_10 = 42009010;
const LC_9_17 = 42009017;

const SQL_LIGACAO = `insert into acervo.mapa_ligacao
  (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, revisado_em, exibir, chave_natural)
  values ($1, $2, $3, $4, $5, $6, $7, 'inferida', $8, 'teste', $9, case when $9 = 'nao_revisada' then null else now() end, $10, $11)
  on conflict (chave_natural) do nothing`;

describe.skipIf(emNeon())("consultas da fila de revisão do Mapa (plano 46)", () => {
  let banco: BancoDeExecucao | undefined;
  let env: Record<string, string> = {};
  let carga: pg.Client;
  const sessoes = {} as Record<CasoDeSessao, string>;
  let pasta: string;

  const semear = async (
    chave: string,
    l: {
      tipo: "tema" | "paralela";
      a: readonly [number, number];
      b: { tipo: "tema"; id: string } | { tipo: "passagem"; inicio: number; fim: number };
      metodo?: string;
      estado?: "nao_revisada" | "confirmada" | "corrigida" | "removida";
      exibir?: boolean;
    },
  ) => {
    await carga.query(SQL_LIGACAO, [
      l.tipo,
      l.a[0],
      l.a[1],
      l.b.tipo,
      l.b.tipo === "tema" ? l.b.id : null,
      l.b.tipo === "passagem" ? l.b.inicio : null,
      l.b.tipo === "passagem" ? l.b.fim : null,
      l.metodo ?? (l.tipo === "tema" ? "tema-dois-modelos" : "robertson-1922"),
      l.estado ?? "nao_revisada",
      l.exibir ?? true,
      `fila-${chave}`,
    ]);
  };

  beforeAll(async () => {
    const preparado = await criarBancoPreparado();
    banco = preparado.banco;
    env = preparado.env;
    Object.assign(process.env, preparado.env);
    const dono = new pg.Client({ connectionString: banco.url });
    await dono.connect();
    for (const caso of [
      "admin-com-segundo-fator",
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      sessoes[caso] = (await criarSessaoDeTeste(dono, caso)).sessaoId;
    }
    await dono.end();
    carga = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }, env) });
    await carga.connect();
    await semearTexto({ livros: [40, 41, 42, 43] }, env);
    await semearMapaDeTeste(env);
    // Linhas só deste arquivo: uma paralela inferida com alvo Passagem (Lc 9:10-17), escondida, e uma ordem a conferir.
    await semear("paralela-passagem-escondida", {
      tipo: "paralela",
      a: [MC_6_30, MC_6_44],
      b: { tipo: "passagem", inicio: LC_9_10, fim: LC_9_17 },
      exibir: false,
    });
    await semear("paralela-passagem-visivel", {
      tipo: "paralela",
      a: [MC_6_30, MC_6_44],
      b: { tipo: "passagem", inicio: LC_9_10, fim: LC_9_17 },
      metodo: "robertson-1922",
      exibir: true,
      estado: "confirmada",
    });
    pasta = mkdtempSync(join(tmpdir(), "fila-precisao-"));
  }, 240_000);

  afterAll(async () => {
    await carga?.end().catch(() => {});
    await obterPool().end();
    if (banco) await removerBancoDeExecucao(banco.nome);
    if (pasta) rmSync(pasta, { recursive: true, force: true });
  });

  const adm = () => sessoes["admin-com-segundo-fator"];
  const todas = { estado: "todas", tipo: "todos", ate: 200 } as const;

  it("controle positivo: o Admin com segundo fator lê as inferidas, inclusive a escondida e a removida", async () => {
    const r = await filaDeRevisao(adm(), todas);
    const estados = new Set(r.itens.map((i) => i.estado));
    expect(estados).toEqual(new Set(["nao_revisada", "confirmada", "corrigida", "removida"]));
    expect(r.itens.some((i) => !i.aparece && i.estado === "nao_revisada")).toBe(true);
    expect(r.itens.some((i) => i.estado === "removida")).toBe(true);
    // Só inferidas, só Temas e Paralelas; nada extraído entra na fila.
    expect(r.itens.every((i) => i.tipo === "tema" || i.tipo === "paralela")).toBe(true);
    expect(r.total).toBe(r.itens.length);
    expect(r.restantes).toBe(0);
  });

  it("sem sessão de Admin com segundo fator a fila vem vazia, e o escondido e o removido nunca aparecem", async () => {
    for (const caso of [
      "admin-sem-segundo-fator",
      "estudante",
      "geracao-antiga",
      "sessao-vencida",
    ] as const) {
      const r = await filaDeRevisao(sessoes[caso], todas);
      expect(r.itens, caso).toEqual([]);
      expect(r.total, caso).toBe(0);
      const c = await contagensDaFila(sessoes[caso]);
      expect(c.porEstado.todas, caso).toBe(0);
      expect(c.resumo, caso).toEqual({ inferidas: 0, revisadas: 0, soNaFila: 0, pendentes: 0 });
    }
    // Controle: o mesmo pedido com a sessão certa traz linhas (o zero acima é da sessão, não do banco).
    expect((await filaDeRevisao(adm(), todas)).itens.length).toBeGreaterThan(0);
  });

  it("um id que não é de sessão falha antes de qualquer leitura", async () => {
    await expect(filaDeRevisao("nao-e-um-uuid", todas)).rejects.toThrow();
  });

  it("os filtros por estado e por tipo separam as linhas e batem com as contagens", async () => {
    const c = await contagensDaFila(adm());
    for (const estado of [
      "pendentes",
      "confirmadas",
      "corrigidas",
      "removidas",
      "todas",
    ] as const) {
      const r = await filaDeRevisao(adm(), { estado, tipo: "todos", ate: 200 });
      expect(r.itens.length, estado).toBe(c.porEstado[estado]);
    }
    const pendentes = await filaDeRevisao(adm(), { ...todas, estado: "pendentes" });
    expect(pendentes.itens.every((i) => i.estado === "nao_revisada")).toBe(true);
    const confirmadas = await filaDeRevisao(adm(), { ...todas, estado: "confirmadas" });
    expect(confirmadas.itens.every((i) => i.estado === "confirmada")).toBe(true);
    const corrigidas = await filaDeRevisao(adm(), { ...todas, estado: "corrigidas" });
    expect(corrigidas.itens.every((i) => i.estado === "corrigida")).toBe(true);
    const removidas = await filaDeRevisao(adm(), { ...todas, estado: "removidas" });
    expect(removidas.itens.every((i) => i.estado === "removida")).toBe(true);

    const temas = await filaDeRevisao(adm(), { ...todas, tipo: "temas" });
    const paralelas = await filaDeRevisao(adm(), { ...todas, tipo: "paralelas" });
    expect(temas.itens.length).toBeGreaterThan(0);
    expect(paralelas.itens.length).toBeGreaterThan(0);
    expect(temas.itens.every((i) => i.tipo === "tema")).toBe(true);
    expect(paralelas.itens.every((i) => i.tipo === "paralela")).toBe(true);
    expect(temas.itens.length + paralelas.itens.length).toBe(c.porEstado.todas);
    // As contagens por estado respeitam o tipo escolhido.
    const cTemas = await contagensDaFila(adm(), "temas");
    expect(cTemas.porEstado.todas).toBe(temas.itens.length);
  });

  it("a ordem é 'só na fila' primeiro e depois a ordem canônica da Passagem de origem", async () => {
    const r = await filaDeRevisao(adm(), todas);
    const primeiraQueAparece = r.itens.findIndex((i) => i.aparece);
    const ultimaSoNaFila = r.itens.map((i) => i.aparece).lastIndexOf(false);
    expect(primeiraQueAparece).toBeGreaterThan(-1);
    expect(ultimaSoNaFila).toBeGreaterThan(-1);
    expect(ultimaSoNaFila).toBeLessThan(primeiraQueAparece);
    // Dentro de cada bloco, a Passagem de origem em ordem de chave.
    for (const bloco of [r.itens.filter((i) => !i.aparece), r.itens.filter((i) => i.aparece)]) {
      const chaves = bloco.map((i) => [i.aInicio, i.aFim]);
      const ordenadas = [...chaves].sort(
        (x, y) => (x[0] as number) - (y[0] as number) || (x[1] as number) - (y[1] as number),
      );
      expect(chaves).toEqual(ordenadas);
    }
    // A removida nunca conta como visível, mesmo com `exibir` verdadeiro na linha (a política do Estudante a esconde).
    expect(r.itens.filter((i) => i.estado === "removida").every((i) => !i.aparece)).toBe(true);
  });

  it("20 por vez: o limite corta, `restantes` conta o que falta e a ordem é estável entre as páginas", async () => {
    for (let i = 0; i < 45; i += 1) {
      await semear(`muitas-${String(i).padStart(2, "0")}`, {
        tipo: "tema",
        a: [40025001 + i, 40025001 + i],
        b: { tipo: "tema", id: ELEMENTOS.temas.providencia.id },
      });
    }
    const primeira = await filaDeRevisao(adm(), {
      estado: "pendentes",
      tipo: "temas",
      ate: POR_VEZ_DA_FILA,
    });
    expect(primeira.itens).toHaveLength(POR_VEZ_DA_FILA);
    expect(primeira.restantes).toBe(primeira.total - POR_VEZ_DA_FILA);
    expect(primeira.restantes).toBeGreaterThan(0);
    const segunda = await filaDeRevisao(adm(), {
      estado: "pendentes",
      tipo: "temas",
      ate: 2 * POR_VEZ_DA_FILA,
    });
    expect(segunda.itens).toHaveLength(2 * POR_VEZ_DA_FILA);
    expect(segunda.itens.slice(0, POR_VEZ_DA_FILA).map((i) => i.id)).toEqual(
      primeira.itens.map((i) => i.id),
    );
    expect(new Set(segunda.itens.map((i) => i.id)).size).toBe(segunda.itens.length);
  });

  it("cada item traz o alvo com nome, o hash, o método e, no Tema, o nome do Tema", async () => {
    const r = await filaDeRevisao(adm(), todas);
    const escondido = r.itens.find(
      (i) => i.alvo.tipo === "tema" && i.alvo.id === CENARIOS.temaEscondido.id,
    );
    expect(escondido).toBeDefined();
    expect(escondido?.alvo).toEqual({
      tipo: "tema",
      id: CENARIOS.temaEscondido.id,
      nome: CENARIOS.temaEscondido.nome,
    });
    expect(escondido?.aparece).toBe(false);
    expect(escondido?.estado).toBe("nao_revisada");
    expect(escondido?.revisadoEm).toBeNull();
    expect(escondido?.chave).toBe("tema-dois-modelos");
    expect(escondido?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(escondido?.origemRef).toBe(
      referenciaDaPassagem(
        CENARIOS.temaEscondido.passagem.inicio,
        CENARIOS.temaEscondido.passagem.fim,
      ),
    );

    // Paralela com alvo Passagem: referência do alvo e três versículos dele.
    const comPassagem = r.itens.find((i) => i.alvo.tipo === "passagem" && !i.aparece);
    expect(comPassagem?.alvo).toMatchObject({
      tipo: "passagem",
      inicio: LC_9_10,
      fim: LC_9_17,
      referencia: "Lucas 9:10-17",
    });
    // Paralela com alvo seção (Robertson): título da seção.
    const comSecao = r.itens.find((i) => i.alvo.tipo === "secao");
    expect(comSecao?.alvo).toMatchObject({
      tipo: "secao",
      titulo: ELEMENTOS.secoes.tempestade.tituloPt,
    });
  });

  it("o texto da Passagem de origem traz os três primeiros versículos e diz quando há mais", async () => {
    const r = await filaDeRevisao(adm(), todas);
    const cincoMil = r.itens.find((i) => i.aInicio === MT_14_13 && i.aFim === MT_14_21);
    expect(cincoMil).toBeDefined();
    expect(cincoMil?.textoDeOrigem.versiculos).toHaveLength(3);
    expect(cincoMil?.textoDeOrigem.versiculos.map((v) => v.numero)).toEqual([13, 14, 15]);
    expect(cincoMil?.textoDeOrigem.temMais).toBe(true);
    for (const v of cincoMil?.textoDeOrigem.versiculos ?? [])
      expect(v.texto.length).toBeGreaterThan(0);
    // Um versículo só: não há "mais".
    const umSo = r.itens.find((i) => i.aInicio === i.aFim);
    if (umSo) expect(umSo.textoDeOrigem.temMais).toBe(false);
    // O alvo Passagem também traz o texto (Lc 9:10-17 tem oito versículos).
    const alvo = r.itens.find((i) => i.alvo.tipo === "passagem");
    expect(alvo?.alvo.tipo === "passagem" && alvo.alvo.texto.versiculos).toHaveLength(3);
    expect(alvo?.alvo.tipo === "passagem" && alvo.alvo.texto.temMais).toBe(true);
  });

  it("o indicador conta inferidas, revisadas e só na fila (a removida já foi decidida, não está só na fila)", async () => {
    const { resumo } = await contagensDaFila(adm());
    const r = await filaDeRevisao(adm(), todas);
    expect(resumo.inferidas).toBe(r.itens.length);
    expect(resumo.revisadas).toBe(r.itens.filter((i) => i.estado !== "nao_revisada").length);
    expect(resumo.soNaFila).toBe(
      r.itens.filter((i) => !i.aparece && i.estado !== "removida").length,
    );
    expect(resumo.pendentes).toBe(r.itens.filter((i) => i.estado === "nao_revisada").length);
    expect(resumo.soNaFila).toBeGreaterThan(0);
  });

  it("o painel junta lista, contagens e indicador numa leitura só", async () => {
    const p = await painelDaFila(adm(), {
      estado: "pendentes",
      tipo: "todos",
      ate: POR_VEZ_DA_FILA,
    });
    const c = await contagensDaFila(adm());
    expect(p.contagens.porEstado).toEqual(c.porEstado);
    expect(p.contagens.resumo).toEqual(c.resumo);
    expect(p.itens.length).toBeLessThanOrEqual(POR_VEZ_DA_FILA);
  });

  describe("a precisão dos Temas é lida do arquivo, nunca escrita à mão", () => {
    const arquivo = (nome: string, corpo: unknown) => {
      const caminho = join(pasta, nome);
      writeFileSync(caminho, typeof corpo === "string" ? corpo : JSON.stringify(corpo));
      return caminho;
    };

    it("aprovado: devolve a precisão em pontos inteiros, a amostra e 'visíveis'", () => {
      const p = lerPrecisaoDosTemas(
        arquivo("ok.json", { aprovado: true, precisao: 0.87, amostra_n: 100, rodada: 1 }),
      );
      expect(p).toEqual({ medida: true, aprovado: true, pontos: 87, amostra: 100 });
    });

    it("reprovado: 'ocultos', e a precisão arredonda para BAIXO (84,6% nunca vira 85%)", () => {
      const p = lerPrecisaoDosTemas(
        arquivo("no.json", { aprovado: false, precisao: 0.846, amostra_n: 100 }),
      );
      expect(p).toEqual({ medida: true, aprovado: false, pontos: 84, amostra: 100 });
    });

    it("ponto flutuante: 0,29 e 0,85 não caem um ponto por erro de conta", () => {
      expect(
        lerPrecisaoDosTemas(arquivo("a.json", { aprovado: false, precisao: 0.29, amostra_n: 10 })),
      ).toMatchObject({ pontos: 29 });
      expect(
        lerPrecisaoDosTemas(arquivo("b.json", { aprovado: true, precisao: 0.85, amostra_n: 100 })),
      ).toMatchObject({ pontos: 85 });
    });

    it("sem arquivo: 'não medida' (nunca um número inventado)", () => {
      expect(lerPrecisaoDosTemas(join(pasta, "nao-existe.json"))).toEqual({ medida: false });
    });

    it("arquivo malformado ou com campo de tipo errado falha alto, em vez de mostrar um número qualquer", () => {
      expect(() => lerPrecisaoDosTemas(arquivo("lixo.json", "isto nao e json"))).toThrow();
      expect(() =>
        lerPrecisaoDosTemas(
          arquivo("tipo.json", { aprovado: "sim", precisao: 0.9, amostra_n: 100 }),
        ),
      ).toThrow();
      expect(() =>
        lerPrecisaoDosTemas(
          arquivo("faixa.json", { aprovado: true, precisao: 87, amostra_n: 100 }),
        ),
      ).toThrow();
      expect(() => lerPrecisaoDosTemas(arquivo("sem.json", { aprovado: true }))).toThrow();
    });

    it("o arquivo do produto, quando existe, é aceito pelo mesmo leitor", () => {
      // Sem o arquivo (o plano 23 o gera) o leitor padrão responde 'não medida'; com ele, o formato real tem de passar.
      const p = lerPrecisaoDosTemas();
      expect(typeof p.medida).toBe("boolean");
    });
  });

  describe("pedaços puros", () => {
    it("a frase da discordância usa os nomes dos dois modelos como o contrato diz", () => {
      expect(fraseDaDiscordancia({ modeloA: "Compaixão", modeloB: "Providência" })).toBe(
        "Modelo A propôs: Compaixão. Modelo B propôs: Providência.",
      );
    });

    it("a referência por extenso, de chave a chave", () => {
      expect(referenciaDaPassagem(MT_14_13, MT_14_21)).toBe("Mateus 14:13-21");
      expect(referenciaDaPassagem(MT_14_13, MT_14_13)).toBe("Mateus 14:13");
      expect(referenciaDaPassagem(40003013, 40004011)).toBe("Mateus 3:13 a 4:11");
      expect(referenciaDaPassagem(99999999, 99999999)).toBe("99999999");
    });

    it("os parâmetros da URL: o que não é conhecido volta ao padrão, e o limite é múltiplo de 20", () => {
      expect(lerEstadoDoFiltro(undefined)).toBe("pendentes");
      expect(lerEstadoDoFiltro("removidas")).toBe("removidas");
      expect(lerEstadoDoFiltro(["todas", "x"])).toBe("todas");
      expect(lerEstadoDoFiltro("<script>")).toBe("pendentes");
      expect(lerTipoDoFiltro(undefined)).toBe("todos");
      expect(lerTipoDoFiltro("temas")).toBe("temas");
      expect(lerTipoDoFiltro("pessoa")).toBe("todos");
      expect(lerLimiteDaFila(undefined)).toBe(20);
      expect(lerLimiteDaFila("40")).toBe(40);
      expect(lerLimiteDaFila("30")).toBe(20);
      expect(lerLimiteDaFila("-20")).toBe(20);
      expect(lerLimiteDaFila("99999999999")).toBe(20);
    });
  });
});
