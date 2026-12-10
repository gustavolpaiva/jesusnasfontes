// Plano 05-05: textos de apresentação da fase como constantes (PROP-01, PROP-05; AD5-12; itens do dono 1 e 3).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import {
  LIMITE_DE_PENDENTES,
  LIMITES,
  lerDecisao,
  lerProposta,
  type Problema,
} from "@/modules/propostas-de-fonte/campos";
import * as textos from "@/modules/propostas-de-fonte/textos";

const CAMPOS = ["autor", "titulo", "edicao", "motivo", "endereco"] as const;
const PROBLEMAS: Problema[] = ["vazio", "longo", "caractere", "forma", "endereco"];

describe("mensagemDeCampo (mensagem por campo e problema, sem nunca receber o valor)", () => {
  for (const campo of CAMPOS) {
    for (const problema of PROBLEMAS) {
      it(`${campo} + ${problema} devolve texto não vazio`, () => {
        const m = textos.mensagemDeCampo(campo, problema);
        expect(typeof m).toBe("string");
        expect(m.trim().length).toBeGreaterThan(0);
      });
    }
  }

  it("o problema longo cita o teto CERTO do campo, e o número vem de LIMITES", () => {
    for (const campo of CAMPOS) {
      expect(textos.mensagemDeCampo(campo, "longo")).toContain(String(LIMITES[campo]));
    }
  });

  // Classe: o número citado é o limite que o validador do CONTEXTO aplica (derivado do próprio validador).
  const UUID = "11111111-2222-4333-8444-555555555555";
  const PROPOSTA_OK = {
    autor: "a",
    titulo: "t",
    edicao: "e",
    motivo: "m",
    endereco: "https://x.org",
  };
  const CASOS = [
    ...CAMPOS.map((campo) => ({
      campo,
      contexto: "proposta" as const,
      teto: LIMITES[campo],
      ler: (v: string) =>
        lerProposta({ ...PROPOSTA_OK, [campo]: campo === "endereco" ? `https://x.org/${v}` : v }),
      cheio: (n: number) =>
        campo === "endereco" ? "a".repeat(n - "https://x.org/".length) : "a".repeat(n),
    })),
    {
      campo: "motivo",
      contexto: "decisao" as const,
      teto: LIMITES.motivoDaDecisaoMax,
      ler: (v: string) => lerDecisao({ propostaId: UUID, decisao: "recusada", motivo: v }),
      cheio: (n: number) => "a".repeat(n),
    },
  ];
  for (const c of CASOS) {
    it(`longo em ${c.campo}/${c.contexto}: aceita no limite, recusa um acima e a mensagem cita esse limite`, () => {
      expect(c.ler(c.cheio(c.teto)).ok).toBe(true);
      const r = c.ler(c.cheio(c.teto + 1));
      expect(r).toEqual({ ok: false, campo: c.campo, problema: "longo" });
      const m = textos.mensagemDeCampo(c.campo, "longo", c.contexto);
      expect(m).toContain(String(c.teto));
      expect(m).not.toMatch(new RegExp(`\\b${c.teto + 1}\\b`));
    });
  }

  it("motivo da decisão: a mensagem não cita o teto da Proposta (1001 caracteres orientava até 1500)", () => {
    const m = textos.mensagemDeCampo("motivo", "longo", "decisao");
    expect(m).toContain(String(LIMITES.motivoDaDecisaoMax));
    expect(m).not.toContain(String(LIMITES.motivo));
  });

  it("motivo da decisão curto: o mínimo citado é o que lerDecisao recusa", () => {
    const min = LIMITES.motivoDaDecisaoMin;
    const ler = (n: number) =>
      lerDecisao({ propostaId: UUID, decisao: "aprovada", motivo: "a".repeat(n) });
    expect(ler(min).ok).toBe(true);
    expect(ler(min - 1)).toEqual({ ok: false, campo: "motivo", problema: "vazio" });
    expect(textos.mensagemDeCampo("motivo", "vazio", "decisao")).toContain(String(min));
  });

  it("campo vazio: a frase do UI-SPEC para autor, título, edição e motivo", () => {
    expect(textos.mensagemDeCampo("autor", "vazio")).toBe("Escreva o autor.");
    expect(textos.mensagemDeCampo("titulo", "vazio")).toBe("Escreva o título.");
    expect(textos.mensagemDeCampo("edicao", "vazio")).toBe("Escreva a edição.");
    expect(textos.mensagemDeCampo("motivo", "vazio")).toBe("Escreva o motivo.");
  });

  it("o problema endereco tem a frase do UI-SPEC no campo endereço", () => {
    expect(textos.mensagemDeCampo("endereco", "endereco")).toBe(
      "Use um endereço que comece com http:// ou https://, sem usuário nem senha. Ou deixe o campo em branco.",
    );
  });
});

describe("mensagens do envio (Tela 1: enviada, limite, limite do dia, duplicata, falha)", () => {
  it("as cinco existem, não vazias; o limite do dia usa o tom do app (pedido do dono, 10/12/2026)", () => {
    expect(Object.keys(textos.MENSAGENS_DO_ENVIO).sort()).toEqual([
      "duplicada",
      "enviada",
      "falha",
      "limite",
      "limiteDoDia",
    ]);
    expect(textos.MENSAGENS_DO_ENVIO.limiteDoDia).toBe(
      "Atenção. Você chegou ao limite de envios de hoje. Tente amanhã.",
    );
    for (const m of Object.values(textos.MENSAGENS_DO_ENVIO)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("a mensagem do limite cita o número de LIMITE_DE_PENDENTES de campos.ts", () => {
    expect(textos.MENSAGENS_DO_ENVIO.limite).toContain(String(LIMITE_DE_PENDENTES));
  });

  it("a de obra já proposta manda ver a situação em Minhas propostas", () => {
    expect(textos.MENSAGENS_DO_ENVIO.duplicada).toContain("Minhas propostas");
  });
});

describe("mensagens do Admin (Tela 3: decisão e estados)", () => {
  it("as seis existem, não vazias", () => {
    expect(Object.keys(textos.MENSAGENS_DO_ADMIN).sort()).toEqual([
      "falha",
      "inexistente",
      "jaDecidida",
      "recusada",
      "segundoFatorVencido",
      "tarefaCriada",
    ]);
    for (const m of Object.values(textos.MENSAGENS_DO_ADMIN)) {
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("tarefa criada: rascunho e nada publicado (AD5-03, PROP-04)", () => {
    expect(textos.MENSAGENS_DO_ADMIN.tarefaCriada).toContain(
      "Tarefa de ficha criada em rascunho. Nada foi publicado para os Estudantes.",
    );
  });

  it("segundo fator vencido é a MESMA frase do painel de fichas (mesmo componente e frase)", () => {
    expect(textos.MENSAGENS_DO_ADMIN.segundoFatorVencido).toBe(MENSAGENS_FICHA.segundoFatorVencido);
  });
});

describe("textos de entrada do Estudante e da Administração", () => {
  it("ENTRADAS: a frase curta e os rótulos dos links do Acervo e da Conta", () => {
    expect(textos.ENTRADAS.frase.trim().length).toBeGreaterThan(0);
    expect(textos.ENTRADAS.proporUmaFonte).toBe("Propor uma Fonte");
    expect(textos.ENTRADAS.minhasPropostas).toBe("Minhas propostas");
  });

  it("ADMIN_ENTRADA: o destino do Menu e a linha sem pendência", () => {
    expect(textos.ADMIN_ENTRADA.destino).toBe("Propostas de fonte");
    expect(textos.ADMIN_ENTRADA.nenhuma).toBe("Nenhuma pendência");
  });

  it("textoDaContagemDePendentes: singular com 1, plural com N (AD5-12)", () => {
    expect(textos.textoDaContagemDePendentes(1)).toBe("1 Proposta de fonte pendente");
    expect(textos.textoDaContagemDePendentes(2)).toBe("2 Propostas de fonte pendentes");
    expect(textos.textoDaContagemDePendentes(5)).toBe("5 Propostas de fonte pendentes");
  });
});

describe("textos de orientação, aviso, ajuda e faixa (UI-SPEC)", () => {
  it("existem, não vazios: orientação PROVISÓRIA, aviso de leitura, ajuda do endereço e faixa da origem", () => {
    for (const t of [
      textos.TEXTO_DE_ORIENTACAO_PROVISORIO,
      textos.CRITERIO_DE_ACEITE_PROVISORIO,
      textos.AVISO_DE_LEITURA,
      textos.AJUDA_DO_ENDERECO,
      textos.FAIXA_DE_ORIGEM,
    ]) {
      expect(t.trim().length).toBeGreaterThan(0);
    }
  });

  it("a orientação é o texto marcado como PROVISÓRIO do dono no UI-SPEC", () => {
    expect(textos.TEXTO_DE_ORIENTACAO_PROVISORIO).toContain("Não é possível enviar arquivo.");
    expect(textos.TEXTO_DE_ORIENTACAO_PROVISORIO).toContain("citação curta");
  });

  it("o critério de aceite diz que aprovar só vale a ficha, e por onde a obra entra (item do dono 1)", () => {
    expect(textos.CRITERIO_DE_ACEITE_PROVISORIO).toContain("vale escrever a ficha");
    expect(textos.CRITERIO_DE_ACEITE_PROVISORIO).toContain("citação curta");
    expect(textos.CRITERIO_DE_ACEITE_PROVISORIO).toContain("painel de Fontes");
  });
});

describe("PROVISORIOS_DO_DONO (texto do dono é PROVISÓRIO e marcado; GATES regra 5)", () => {
  const nomesProvisorios = Object.keys(textos).filter((n) => n.endsWith("_PROVISORIO"));

  it("PROVISORIOS_DO_DONO confere nos dois sentidos com as constantes exportadas _PROVISORIO", () => {
    const daLista = textos.PROVISORIOS_DO_DONO.filter((e) => e.tipo === "texto").map(
      (e) => e.constante,
    );
    expect(daLista.sort()).toEqual([...nomesProvisorios].sort());
  });

  it("cada item carrega o item do dono a que pertence: 1 critério, 2 limite, 3 orientação", () => {
    const item = new Map(textos.PROVISORIOS_DO_DONO.map((e) => [e.constante, e.itemDoDono]));
    expect(item.get("TEXTO_DE_ORIENTACAO_PROVISORIO")).toBe(3);
    expect(item.get("CRITERIO_DE_ACEITE_PROVISORIO")).toBe(1);
    expect(item.get("LIMITE_DE_PENDENTES")).toBe(2);
  });

  it("LIMITE_DE_PENDENTES entra como PARÂMETRO (número), não como texto, com o valor de campos.ts", () => {
    const parametro = textos.PROVISORIOS_DO_DONO.find((e) => e.constante === "LIMITE_DE_PENDENTES");
    expect(parametro?.tipo).toBe("parametro");
    expect(typeof parametro?.valor).toBe("number");
    expect(parametro?.valor).toBe(LIMITE_DE_PENDENTES);
  });

  it("campos.ts marca LIMITE_DE_PENDENTES com PROVISORIO (mudá-lo exige nova migração)", () => {
    const fonte = readFileSync(
      join(process.cwd(), "src/modules/propostas-de-fonte/campos.ts"),
      "utf8",
    );
    const i = fonte.indexOf("export const LIMITE_DE_PENDENTES");
    expect(i).toBeGreaterThan(-1);
    expect(fonte.slice(Math.max(0, i - 400), i + 200)).toContain("PROVISORIO");
  });
});

describe("varredura dos textos exportados (nenhum endereço, e-mail, provedor ou termo vetado)", () => {
  const VETADOS = [
    "http",
    "@",
    "claude",
    "ollama",
    "cloudflare",
    "sugest",
    "fonte pendente",
    "contribui",
    "usu\u00e1r",
    "usuario",
  ];

  function coletarTextos(v: unknown, achados: string[] = []): string[] {
    if (typeof v === "string") achados.push(v);
    else if (Array.isArray(v)) for (const x of v) coletarTextos(x, achados);
    else if (typeof v === "object" && v !== null)
      for (const x of Object.values(v as Record<string, unknown>)) coletarTextos(x, achados);
    return achados;
  }

  it("a varredura acha textos de verdade (não passa vazia)", () => {
    expect(coletarTextos(textos).length).toBeGreaterThan(10);
  });

  it("nenhum texto exportado contém termo vetado", () => {
    for (const texto of coletarTextos(textos)) {
      const minusculo = texto.toLowerCase();
      for (const termo of VETADOS) {
        expect(minusculo.includes(termo), `termo "${termo}" em: ${texto.slice(0, 60)}`).toBe(false);
      }
    }
  });
});
