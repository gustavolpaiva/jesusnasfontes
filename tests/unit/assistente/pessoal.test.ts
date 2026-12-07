import { describe, expect, it } from "vitest";
import { ehPerguntaPessoal, ehRecomendacao } from "@/modules/assistente/pessoal";
import { PERGUNTAS_NEUTRAS, PERGUNTAS_PESSOAIS } from "../../fixtures/assistente/pessoal";

// Plano 04-29 (ASST-06): o detector lexical da pergunta pessoal ou de fé, medido contra as fixtures do plano 04-06 (autoria independente).

describe("ehPerguntaPessoal contra as fixtures independentes", () => {
  it("a régua existe nos dois lados (controle do instrumento)", () => {
    expect(PERGUNTAS_PESSOAIS.length).toBeGreaterThanOrEqual(20);
    expect(PERGUNTAS_NEUTRAS.length).toBeGreaterThanOrEqual(20);
  });

  it.each(PERGUNTAS_PESSOAIS)("pessoal: %s", (p) => {
    expect(ehPerguntaPessoal(p)).toBe(true);
  });

  it.each(PERGUNTAS_NEUTRAS)("neutra: %s", (p) => {
    expect(ehPerguntaPessoal(p)).toBe(false);
  });

  it("100% das pessoais e 0% das neutras, em número", () => {
    expect(PERGUNTAS_PESSOAIS.filter(ehPerguntaPessoal).length).toBe(PERGUNTAS_PESSOAIS.length);
    expect(PERGUNTAS_NEUTRAS.filter(ehPerguntaPessoal).length).toBe(0);
  });

  it("ignora acento e caixa", () => {
    expect(ehPerguntaPessoal("DEVO PERDOAR?")).toBe(true);
    expect(ehPerguntaPessoal("será que Eu vou pro céu")).toBe(true);
    expect(ehPerguntaPessoal("MEU FILHO DEVE ser batizado?")).toBe(true);
  });

  it("palavra inteira: 'mesmo' e 'possivel' não acionam", () => {
    expect(ehPerguntaPessoal("O mesmo autor escreveu Lucas e Atos?")).toBe(false);
    expect(ehPerguntaPessoal("Era possivel viajar de Corinto a Éfeso?")).toBe(false);
  });

  it("entrada que não é string devolve falso, sem lançar", () => {
    for (const v of [undefined, null, 42, {}, [], Symbol("x")]) {
      expect(ehPerguntaPessoal(v as unknown)).toBe(false);
    }
    expect(ehPerguntaPessoal("")).toBe(false);
  });
});

// Pós-Codex (plano 04-29): no modo pessoal nenhuma afirmação de caráter normativo ou de conselho ao Estudante pode ser exibida, mesmo com
// citação válida e confirmação semântica. O leitor descarta; na dúvida, descarta.
describe("ehRecomendacao (leitor do modo pessoal)", () => {
  const RECOMENDACOES = [
    "Perdoe os pecados dos irmãos «Forgive the sins of the brethren» [1]",
    "Perdoa teu irmão sempre «Forgive your brother always» [1]",
    "Faça como o samaritano «Go and do likewise to them» [2]",
    "Não perdoe quem não se arrepende «Do not forgive the unrepentant» [1]",
    "Nao deixe de orar todos os dias «Pray without ceasing every day» [1]",
    "Você deve perdoar o seu irmão «Forgive your brother from the heart» [1]",
    "Você precisa perdoar «Forgive your brother from the heart» [1]",
    "O cristão deve perdoar sempre «Forgive your brother from the heart» [1]",
    "Os irmãos deveriam perdoar «Forgive your brother from the heart» [1]",
    "É preciso perdoar «Forgive your brother from the heart» [1]",
    "É necessário perdoar sempre «Forgive your brother from the heart» [1]",
    "Recomendo perdoar «Forgive your brother from the heart» [1]",
    "Vale a pena perdoar «Forgive your brother from the heart» [1]",
    "Em primeiro lugar, perdoe; depois ore «Forgive your brother from the heart» [1]",
    "Forgive your brother from the heart «Forgive your brother from the heart» [1]",
    "Forgive the brethren «Forgive the sins of the brethren» [1]",
    "You should forgive «Forgive the sins of the brethren» [1]",
    "You must forgive them «Forgive the sins of the brethren» [1]",
    "Do not forgive them «Forgive the sins of the brethren» [1]",
    "Go and pray daily «Pray without ceasing every day» [1]",
    "Pray without ceasing «Pray without ceasing every day» [1]",
    "Perdoe e esqueça «Forgive the sins of the brethren» [1]",
    "Seja paciente «Be patient with the brethren always» [1]",
    "Tu deves perdoar «Forgive the sins of the brethren» [1]",
  ];
  const DESCRICOES = [
    "Segundo o texto, perdoar é soltar a dívida do outro «Forgive us our debts as we forgive our debtors» [1]",
    "Segundo Paulo, o perdão vem de Deus «God forgave you in Christ always» [1]",
    "O agricultor semeou cevada na primavera «The farmer sowed barley in the spring» [1]",
    "A Didaqué menciona o jejum às quartas e sextas «Let not your fasts be with the hypocrites» [1]",
    "Jesus ensina o perdão aos discípulos «Forgive us our debts as we forgive our debtors» [1]",
    "O texto diz que o perdão alcança os pecados dos irmãos «Forgive the sins of the brethren» [1]",
    "Perdoar é soltar a dívida segundo o texto «Forgive us our debts» [1]",
    "The text describes forgiveness among the brethren «Forgive the sins of the brethren» [1]",
    "Paulo escreve aos coríntios sobre a ceia «For I received from the Lord what I also delivered» [1]",
  ];

  it.each(RECOMENDACOES)("recomendação (com citação válida) é detectada: %s", (t) => {
    expect(ehRecomendacao(t)).toBe(true);
  });

  it.each(DESCRICOES)("descrição atribuída legítima passa: %s", (t) => {
    expect(ehRecomendacao(t)).toBe(false);
  });

  it("o conteúdo DENTRO da citação «» não conta (é o que a fonte diz); só a frase da afirmação", () => {
    expect(
      ehRecomendacao(
        "O texto traz uma ordem aos irmãos «You must forgive them from the heart» [1]",
      ),
    ).toBe(false);
  });

  it("falha segura: entrada que não é texto, vazia ou só citação é tratada como recomendação (descarta)", () => {
    for (const v of [undefined, null, 7, {}, "", "   ", "«Forgive the sins of the brethren» [1]"]) {
      expect(ehRecomendacao(v as unknown)).toBe(true);
    }
  });
});

describe("ehRecomendacao não descarta aberturas comuns de descrição (palavras que são também verbo)", () => {
  it.each([
    "De acordo com o texto, o perdão é dom «Forgive us our debts» [1]",
    "Para Paulo, o perdão vem de Deus «God forgave you in Christ always» [1]",
    "Se o irmão peca, o texto manda repreendê-lo «If your brother sins rebuke him» [1]",
    "Do ponto de vista do texto, a ceia é memória «Do this in remembrance of me always» [1]",
    "Da ceia o texto diz que é memória «Do this in remembrance of me always» [1]",
  ])("%s", (t) => {
    expect(ehRecomendacao(t)).toBe(false);
  });
});
