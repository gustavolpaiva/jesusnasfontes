import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// As três ações do item da fila e o formulário de correção (plano 03-47; MAPA-09, D-06; T-03-66, T-03-67). Sem navegador: o que
// a marcação do servidor já diz (quais botões, qual variante, o que está aberto, o que é `aria-disabled`) e a exclusão da trava
// de uma escrita por vez. O clique, o diálogo e o foco em navegador são do plano 48. As Server Actions e o roteador são
// substituídos: aqui não há banco nem sessão.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/modules/mapa/acoes-revisao", () => ({
  confirmarLigacaoAction: vi.fn(),
  corrigirLigacaoAction: vi.fn(),
  removerLigacaoAction: vi.fn(),
}));

const { AcoesDaRevisao, AvisoDaFila, soltarATrava, tomarATrava } = await import(
  "@/components/mapa/acoes-da-revisao"
);
const { FormularioDeCorrecao } = await import("@/components/mapa/formulario-de-correcao");
const { FILA } = await import("@/modules/mapa/textos");

const ID = "3f2b8c1e-6a4d-4e7b-9c1d-2a5f8e0b7c13";
const HASH = "ab".repeat(32);
const VOCABULARIO = [
  { id: "perdao", nome: "Perdão" },
  { id: "oracao", nome: "Oração" },
];

describe("AcoesDaRevisao: os três verbos", () => {
  const html = renderToStaticMarkup(
    createElement(AcoesDaRevisao, {
      id: ID,
      hash: HASH,
      tipo: "tema",
      vocabulario: VOCABULARIO,
    }),
  );

  it("traz 'Confirmar ligação', 'Corrigir ligação' e 'Remover ligação', com o objeto dito", () => {
    expect(html).toContain(">Confirmar ligação<");
    expect(html).toContain(">Corrigir ligação<");
    expect(html).toContain(">Remover ligação<");
  });

  it("nenhum primário por item: confirmar e corrigir são secundários e remover é destrutivo (contorno)", () => {
    const botoes = html.match(/<button[^>]*>/g) ?? [];
    expect(botoes).toHaveLength(3);
    for (const b of botoes) {
      // O primário é o único que tem o fundo `bg-primary`; o destrutivo sólido só existe dentro do diálogo.
      expect(b).not.toContain("bg-primary");
      expect(b).not.toContain("bg-signal-error");
    }
    const remover = botoes.find((b) => b.includes('data-slot="remover-ligacao"')) ?? "";
    expect(remover).toContain("border-signal-error");
    expect(remover).toContain("text-signal-error");
    const confirmar = botoes.find((b) => b.includes('data-slot="confirmar-ligacao"')) ?? "";
    expect(confirmar).toContain("border-input");
  });

  it("os botões têm 44 px de altura mínima", () => {
    expect((html.match(/min-h-11/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("antes de qualquer clique: nada `aria-disabled`, formulário fechado, sem mensagem de erro", () => {
    expect(html).not.toContain('aria-disabled="');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(FILA.acoes.salvarCorrecao);
    expect(html).not.toContain('data-slot="erro-da-revisao"');
  });

  it("o diálogo de remoção só existe aberto: o servidor não o renderiza", () => {
    expect(html).not.toContain(FILA.dialogoDeRemocao.titulo);
  });

  it("não leva o hash nem o id na marcação (só o servidor e a ação os conhecem)", () => {
    expect(html).not.toContain(HASH);
    expect(html).not.toContain(ID);
  });
});

describe("AvisoDaFila: a região de status fora da lista", () => {
  it("é uma região viva, focável por programa, vazia até haver sucesso", () => {
    const html = renderToStaticMarkup(createElement(AvisoDaFila));
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('data-slot="aviso-da-fila"');
    expect(html).not.toContain("Feito.");
  });
});

describe("a trava de uma escrita por vez em toda a lista (T-03-66)", () => {
  it("a segunda tentativa, no mesmo quadro, é recusada até a trava ser devolvida", () => {
    expect(tomarATrava()).toBe(true);
    expect(tomarATrava()).toBe(false);
    expect(tomarATrava()).toBe(false);
    soltarATrava();
    expect(tomarATrava()).toBe(true);
    soltarATrava();
  });

  it("devolver duas vezes não cria trava negativa nem libera outra escrita", () => {
    soltarATrava();
    soltarATrava();
    expect(tomarATrava()).toBe(true);
    expect(tomarATrava()).toBe(false);
    soltarATrava();
  });
});

describe("FormularioDeCorrecao: o único primário da tela", () => {
  const props = {
    vocabulario: VOCABULARIO,
    propostos: [],
    ocupado: false,
    salvando: false,
    aoSalvar: () => {},
    aoCancelar: () => {},
  } as const;

  it("Tema: 'Salvar correção' é o único primário, 'Cancelar correção' é ghost, e sem Tema escolhido fica aria-disabled", () => {
    const html = renderToStaticMarkup(
      createElement(FormularioDeCorrecao, { ...props, tipo: "tema" }),
    );
    expect((html.match(/bg-primary/g) ?? []).length).toBe(1);
    expect(html).toContain("min-h-12");
    expect(html).toContain(">Salvar correção<");
    expect(html).toContain(">Cancelar correção<");
    const salvar = (html.match(/<button[^>]*data-slot="salvar-correcao"[^>]*>/) ?? [""])[0];
    expect(salvar).toContain('aria-disabled="true"');
    expect(salvar).not.toMatch(/\sdisabled(=|\s|>)/);
    const cancelar = (html.match(/<button[^>]*data-slot="cancelar-correcao"[^>]*>/) ?? [""])[0];
    expect(cancelar).toContain("border-transparent");
    expect(html).toContain("Buscar Tema");
    expect(html).toContain("Novo Tema");
  });

  it("sem `select` e sem `combobox` no formulário", () => {
    for (const tipo of ["tema", "paralela"] as const) {
      const html = renderToStaticMarkup(createElement(FormularioDeCorrecao, { ...props, tipo }));
      expect(html).not.toMatch(/<select/);
      expect(html).not.toContain("combobox");
    }
  });

  it("Passagem paralela: o campo 'Passagem de destino' com a dica do contrato, e salvar habilitado", () => {
    const html = renderToStaticMarkup(
      createElement(FormularioDeCorrecao, { ...props, tipo: "paralela" }),
    );
    expect(html).toContain("Passagem de destino");
    expect(html).toContain("Escreva uma Passagem como “Lc 9:10-17”.");
    expect(html).not.toContain("Buscar Tema");
    expect((html.match(/bg-primary/g) ?? []).length).toBe(1);
    const salvar = (html.match(/<button[^>]*data-slot="salvar-correcao"[^>]*>/) ?? [""])[0];
    expect(salvar).not.toContain('aria-disabled="');
  });

  it("com uma escrita no ar em qualquer lugar da lista, 'Salvar correção' fica aria-disabled e continua focável", () => {
    const html = renderToStaticMarkup(
      createElement(FormularioDeCorrecao, { ...props, tipo: "paralela", ocupado: true }),
    );
    const salvar = (html.match(/<button[^>]*data-slot="salvar-correcao"[^>]*>/) ?? [""])[0];
    expect(salvar).toContain('aria-disabled="true"');
    expect(salvar).not.toMatch(/\sdisabled(=|\s|>)/);
  });

  it("é este formulário que salva: o botão diz que está ocupado e o campo não aceita mais digitação", () => {
    const html = renderToStaticMarkup(
      createElement(FormularioDeCorrecao, {
        ...props,
        tipo: "paralela",
        ocupado: true,
        salvando: true,
      }),
    );
    const salvar = (html.match(/<button[^>]*data-slot="salvar-correcao"[^>]*>/) ?? [""])[0];
    expect(salvar).toContain('aria-busy="true"');
    expect(html).toMatch(/<input[^>]*disabled/);
  });
});
