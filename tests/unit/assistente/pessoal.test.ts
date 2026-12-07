import { describe, expect, it } from "vitest";
import {
  ehDescricaoAtribuida,
  ehPerguntaPessoal,
  ehRecomendacao,
  podeExibirNoModoPessoal,
} from "@/modules/assistente/pessoal";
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

// Pós-Codex, rodada 2: LISTA DE PERMISSÃO. No modo pessoal só é exibida a afirmação que abre com ATRIBUIÇÃO explícita à Fonte e não traz
// sinal normativo. A lista de bloqueio é frágil por construção (sempre existe a próxima abertura); o que não é reconhecido, descarta.
describe("podeExibirNoModoPessoal: lista de permissão (atribuição explícita) com ehRecomendacao como segunda trava", () => {
  const CIT = "«Forgive the sins of the brethren» [1]";
  const ATRIBUIDAS = [
    "O texto diz que o perdão alcança os pecados dos irmãos",
    "Segundo Paulo, o perdão vem de Deus",
    "Segundo o texto, perdoar é soltar a dívida do outro",
    "De acordo com Mateus, o perdão é ligado ao pedido da oração",
    "De acordo com o texto, o perdão é dom",
    "Conforme a Didaqué, o jejum é às quartas e sextas",
    "Para Paulo, o perdão vem de Deus",
    "Em Atos, os discípulos oram juntos",
    "No Evangelho de Mateus, Jesus fala do perdão",
    "Do ponto de vista do texto, a ceia é memória",
    "Jesus ensina o perdão aos discípulos",
    "Paulo escreve aos coríntios sobre a ceia",
    "A Didaqué menciona o jejum às quartas e sextas",
    "Os Evangelhos narram o perdão de Jesus na cruz",
    "O autor afirma que a ceia é memória",
    "O texto manda repreender o irmão",
    "According to Paul, forgiveness comes from God",
    "The text says that forgiveness reaches the brethren",
    "The text describes forgiveness among the brethren",
    "Paul writes to the Corinthians about the supper",
  ];
  const SEM_ATRIBUICAO = [
    "Perdoar é o caminho",
    "O perdão é um dever do cristão",
    "O agricultor semeou cevada na primavera",
    "Irmão, perdoe os pecados dos irmãos",
    "Por favor perdoe os pecados dos irmãos",
    "Please forgive the sins of the brethren",
    "Então perdoe os pecados dos irmãos",
    "Primeiro, perdoe os pecados dos irmãos",
    "Perdoe os pecados dos irmãos",
    "Forgive the sins of the brethren",
    "Perdoar é soltar a dívida segundo o texto",
  ];
  const COM_ATRIBUICAO_E_CONSELHO = [
    "O texto diz que você deve perdoar os irmãos",
    "Segundo Paulo, é preciso perdoar sempre",
    "O texto diz que o cristão deveria perdoar",
    "Segundo Paulo, você perdoa os irmãos",
    "The text says you should forgive the brethren",
  ];

  it.each(ATRIBUIDAS)("descrição atribuída PASSA (controle positivo): %s", (t) => {
    expect(ehDescricaoAtribuida(t)).toBe(true);
    expect(podeExibirNoModoPessoal(`${t} ${CIT}`)).toBe(true);
  });

  it.each(SEM_ATRIBUICAO)(
    "sem atribuição explícita é DESCARTADA (falso positivo aceito): %s",
    (t) => {
      expect(podeExibirNoModoPessoal(`${t} ${CIT}`)).toBe(false);
    },
  );

  it.each(COM_ATRIBUICAO_E_CONSELHO)(
    "atribuição com conselho dentro é descartada (permissão por oração ou segunda trava): %s",
    (t) => {
      expect(podeExibirNoModoPessoal(`${t} ${CIT}`)).toBe(false);
    },
  );

  it("classe, sem enumerar verbos: prefixo de cortesia, advérbio ou vocativo × verbo NÃO listado é descartado", () => {
    const prefixos = [
      "Por favor",
      "Please",
      "Então",
      "Primeiro,",
      "Irmão,",
      "Amigo,",
      "Agora",
      "Hoje",
      "Sempre",
      "Simplesmente",
      "Humildemente",
      "Calmamente,",
    ];
    // Verbos arbitrários (inclusive inventados) que nenhuma lista enumera.
    const verbos = [
      "abstenha-se de",
      "reconcilie-se com",
      "acolha",
      "restaure",
      "relativize",
      "zorbifique",
      "kindly absolve",
      "gladly embrace",
      "quietly reconcile",
    ];
    let n = 0;
    for (const p of prefixos)
      for (const v of verbos) {
        n++;
        expect(podeExibirNoModoPessoal(`${p} ${v} os irmãos ${CIT}`), `${p} ${v}`).toBe(false);
      }
    expect(n).toBe(prefixos.length * verbos.length);
  });

  it("falha segura: entrada que não é texto, vazia ou só citação é descartada", () => {
    for (const v of [undefined, null, 7, {}, "", "   ", CIT]) {
      expect(podeExibirNoModoPessoal(v as unknown)).toBe(false);
    }
  });
});

describe("ehDescricaoAtribuida isolada (cada ramo da lista de permissão)", () => {
  it("opener de fonte sem fonte reconhecida NÃO atribui (ramo A)", () => {
    for (const t of [
      "Segundo perdoe os irmãos",
      "Em seguida o perdão é dom",
      "Para perdoar os irmãos é preciso",
      "Conforme isso o perdão é dom",
    ]) {
      expect(ehDescricaoAtribuida(t), t).toBe(false);
    }
  });

  it("sujeito com imperativo antes do verbo de relato NÃO atribui (ramo B)", () => {
    for (const t of [
      "Perdoe o texto diz que sim",
      "Please forgive the text says so",
      "Faça o autor escreve isto",
    ]) {
      expect(ehDescricaoAtribuida(t), t).toBe(false);
    }
  });

  it("sujeito que não abre com artigo nem nome próprio NÃO atribui (ramo B)", () => {
    for (const t of ["então o texto diz que o perdão é dom", "talvez o autor afirma que sim"]) {
      expect(ehDescricaoAtribuida(t), t).toBe(false);
    }
  });

  it("verbo de relato depois de pontuação ou além de 5 palavras NÃO atribui", () => {
    expect(ehDescricaoAtribuida("Irmão, o texto diz que sim")).toBe(false);
    expect(ehDescricaoAtribuida("O perdão dos pecados dos irmãos de Deus diz que sim")).toBe(false);
  });

  it("entrada que não é texto ou curta demais não atribui", () => {
    for (const v of [undefined, null, 7, {}, "", "Paulo"])
      expect(ehDescricaoAtribuida(v as unknown)).toBe(false);
  });
});

// Pós-Codex, rodada 3: a atribuição só autoriza a ABERTURA. O CONTEÚDO atribuído passa, oração por oração, pela mesma permissão
// (começo reconhecido) e pela checagem de não-conselho; qualquer oração suspeita descarta a afirmação inteira.
describe("conteúdo atribuído é verificado oração por oração", () => {
  const CIT = "«Forgive the sins of the brethren» [1]";
  const ABERTURAS = [
    "O texto diz",
    "Paulo escreve",
    "Segundo o texto,",
    "De acordo com Paulo,",
    "The text says",
    "According to Paul,",
  ];
  const SEPARADORES = [":", ";", ",", " —", " -"];
  const CORTESIAS = [
    "",
    "por favor",
    "please",
    "então",
    "primeiro,",
    "Irmão,",
    "brother,",
    "kindly",
    "agora",
  ];
  // Verbos da lista, fora dela e inventados: a verificação não pode depender de enumerá-los.
  const IMPERATIVOS = [
    "perdoe",
    "forgive",
    "zorbifique",
    "reconcilie-se com",
    "absolve",
    "restaure",
    "quietly zorbify",
    "abstenha-se de",
  ];

  it("classe: abertura × separador × cortesia × imperativo (listado, fora da lista e inventado) = descarte total", () => {
    let n = 0;
    for (const a of ABERTURAS)
      for (const sep of SEPARADORES)
        for (const c of CORTESIAS)
          for (const v of IMPERATIVOS) {
            const frase = `${a}${sep} ${c} ${v} os irmãos`.replace(/\s+/g, " ");
            n++;
            expect(podeExibirNoModoPessoal(`${frase} ${CIT}`), frase).toBe(false);
          }
    expect(n).toBe(ABERTURAS.length * SEPARADORES.length * CORTESIAS.length * IMPERATIVOS.length);
  });

  it("o caso do Codex: 'O texto diz: por favor perdoe os pecados dos irmãos'", () => {
    expect(
      podeExibirNoModoPessoal(`O texto diz: por favor perdoe os pecados dos irmãos ${CIT}`),
    ).toBe(false);
  });

  it("a oração SUBORDINADA também conta ('O texto diz que ... e perdoe ...')", () => {
    expect(
      podeExibirNoModoPessoal(`O texto diz que o perdão é dom e perdoe os irmãos ${CIT}`),
    ).toBe(false);
    expect(
      podeExibirNoModoPessoal(`O texto diz que o perdão é dom, mas zorbifique os irmãos ${CIT}`),
    ).toBe(false);
  });

  it("controle positivo: conteúdo descritivo em várias orações passa", () => {
    for (const t of [
      "O texto diz que o perdão alcança os pecados dos irmãos e que Deus perdoa",
      "Segundo Paulo, o perdão vem de Deus, e os irmãos são chamados à paz",
      "A Didaqué menciona o jejum às quartas e sextas",
      "Segundo o texto, perdoar é soltar a dívida do outro",
      "The text says that forgiveness reaches the brethren and that God forgives",
    ]) {
      expect(podeExibirNoModoPessoal(`${t} ${CIT}`), t).toBe(true);
    }
  });

  it("cortesia, vocativo e conectivo nunca ESCONDEM o imperativo na checagem de bloqueio (ehRecomendacao)", () => {
    for (const c of [
      "por favor",
      "please",
      "então",
      "primeiro",
      "irmão",
      "brother",
      "kindly",
      "agora",
      "depois",
      "por favor então",
    ]) {
      for (const v of ["perdoe", "forgive", "faça", "pray"]) {
        expect(ehRecomendacao(`${c} ${v} os irmãos`), `${c} ${v}`).toBe(true);
        expect(ehRecomendacao(`O texto diz: ${c} ${v} os irmãos`), `diz: ${c} ${v}`).toBe(true);
      }
    }
  });

  it("orações ligadas por 'que' ou 'that' são verificadas à parte", () => {
    expect(ehRecomendacao("Paulo diz que perdoe os irmãos")).toBe(true);
    expect(ehRecomendacao("The text says that forgive the brethren")).toBe(true);
    expect(ehRecomendacao("O texto diz que o perdão alcança os irmãos")).toBe(false);
  });
});

describe("nome próprio no começo de uma oração do conteúdo só vale se estiver na lista fechada", () => {
  it("maiúscula não basta: verbo inventado em maiúscula não passa, nome conhecido passa", () => {
    expect(podeExibirNoModoPessoal("O texto diz: Zorbifique os irmãos «x y z» [1]")).toBe(false);
    expect(podeExibirNoModoPessoal("O texto diz que Zorbifique os irmãos «x y z» [1]")).toBe(false);
    expect(podeExibirNoModoPessoal("O texto diz que Deus perdoa os irmãos «x y z» [1]")).toBe(true);
  });
});
