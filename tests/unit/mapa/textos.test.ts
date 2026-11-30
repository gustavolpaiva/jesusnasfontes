import { describe, expect, it } from "vitest";
import {
  BUSCA,
  CREDITOS,
  DESENHO,
  FILA,
  NAVEGACAO,
  NO,
  PASSAGEM,
  RESULTADO,
} from "@/modules/mapa/textos";

// Contrato de copy das telas do Mapa (plano 03-03; 03-UI-SPEC "Contrato de copy", com as duas
// recomendações do checker: "Buscar no Mapa" e "Confirmar ligação", e o lede da fila corrigido para
// dizer que só os Temas esperam o limiar). Os rótulos de origem não se repetem aqui: moram em
// rotulos.ts e textos.ts os importa. Nada de exclamação, termo evitado, grego ou ano fora das datas
// de revisão (D-08, MAPA-11).

function textosDe(valor: unknown, saida: string[] = []): string[] {
  if (typeof valor === "string") saida.push(valor);
  else if (valor !== null && typeof valor === "object")
    for (const v of Object.values(valor)) textosDe(v, saida);
  return saida;
}

// As funções recebem o que varia (número, termo, data, nome) e devolvem a frase do contrato; o
// varredor confere as constantes, esta lista confere o que as funções produzem.
const CHAMADAS: string[] = [
  NAVEGACAO.pendenciaEmMeta(2),
  NAVEGACAO.ligacoesARevisar(1),
  NAVEGACAO.ligacoesARevisar(2),
  RESULTADO.contagem(0, 0, "perdão"),
  RESULTADO.contagem(1, 1, "perdão"),
  RESULTADO.contagem(1, 2, "perdão"),
  RESULTADO.contagem(2, 1, "perdão"),
  RESULTADO.contagem(2, 3, "perdão"),
  RESULTADO.avisoDoGrego("amor"),
  RESULTADO.versiculosDoGrupo(1),
  RESULTADO.versiculosDoGrupo(2),
  RESULTADO.emDoisGrupos("philéō"),
  RESULTADO.passagemDoVersiculo("A multiplicação dos pães"),
  RESULTADO.pessoas(2),
  RESULTADO.lugares(3),
  RESULTADO.temas(4),
  RESULTADO.passagens(1),
  RESULTADO.passagens(2),
  PASSAGEM.ligacoes(1),
  PASSAGEM.ligacoes(2),
  PASSAGEM.mesmoEvento("Jesus alimenta a multidão"),
  PASSAGEM.votos(1),
  PASSAGEM.votos(2),
  PASSAGEM.mostrarTodas(2, "Paralelas"),
  PASSAGEM.mostrarMais(2),
  NO.contagem(1),
  NO.contagem(2),
  NO.explicacaoDoDesenho(1),
  NO.explicacaoDoDesenho(40),
  DESENHO.nomeDoCanvas("Pilatos"),
  DESENHO.lista(1),
  DESENHO.lista(40),
  DESENHO.detalheSelecionado("Pilatos"),
  DESENHO.detalheAbrir("Pilatos"),
  FILA.indicador.inferidas(1),
  FILA.indicador.inferidas(2),
  FILA.indicador.revisadas(1),
  FILA.indicador.revisadas(2),
  FILA.indicador.soNaFila(1),
  FILA.indicador.soNaFila(2),
  FILA.precisaoDosTemas.visiveis(85, 3),
  FILA.precisaoDosTemas.ocultos(84),
  FILA.filtros.pendentes(2),
  FILA.filtros.confirmadas(2),
  FILA.filtros.corrigidas(2),
  FILA.filtros.removidas(2),
  FILA.filtros.todas(2),
  FILA.estados.confirmadaEm("29/11/2026"),
  FILA.estados.corrigidaEm("29/11/2026"),
  FILA.estados.removidaEm("29/11/2026"),
  FILA.conteudo.temaProposto("Perdão"),
  FILA.conteudo.passagemParalelaProposta("Lc 9:10-17"),
  FILA.conteudo.modeloAPropos("Perdão"),
  FILA.conteudo.modeloBPropos("Batismo"),
  FILA.sucesso.confirmada("29/11/2026"),
  FILA.sucesso.corrigida("Perdão"),
  FILA.correcao.nenhumEncontrado("perd"),
];

const TODAS_AS_STRINGS = [
  ...textosDe([NAVEGACAO, BUSCA, RESULTADO, PASSAGEM, NO, DESENHO, FILA, CREDITOS]),
  ...CHAMADAS,
];

const TERMOS_A_EVITAR = [
  "grafo",
  "mapa mental",
  "mapa histórico",
  "perícope",
  "sugestão",
  "ligação automática",
  "ligação real",
  "ligação confirmada",
] as const;
const BLOCO_GREGO = /[\u0370-\u03FF\u1F00-\u1FFF]/;
const ANO = /\d{3,4}/;
const DATA_DE_REVISAO = /\d{1,2}\/\d{1,2}\/\d{3,4}/g;
const TAG_COMO_PALAVRA = /\btag\b/i;

describe("contrato de copy das telas do Mapa", () => {
  it("o botão primário e os três verbos da fila dizem o objeto (recomendações do checker)", () => {
    expect(BUSCA.botaoBuscar).toBe("Buscar no Mapa");
    expect(FILA.acoes.confirmar).toBe("Confirmar ligação");
    expect(FILA.acoes.corrigir).toBe("Corrigir ligação");
    expect(FILA.acoes.remover).toBe("Remover ligação");
  });

  it("o lede da fila corrigido: só os Temas esperam o limiar de precisão", () => {
    expect(FILA.lede).toBe(
      "Aqui você revisa as ligações que a IA inferiu. Elas já aparecem para os Estudantes com o rótulo “Inferida por IA”; só os Temas esperam passar do limiar de precisão. Não é preciso zerar a fila.",
    );
  });

  it("a contagem tem singular e plural (UI-SPEC, /mapa)", () => {
    expect(RESULTADO.contagem(0, 0, "perdão")).toBe("Nenhum versículo para “perdão”");
    expect(RESULTADO.contagem(1, 1, "perdão")).toBe("1 versículo em 1 Passagem para “perdão”");
    expect(RESULTADO.contagem(1, 2, "perdão")).toBe("1 versículo em 2 Passagens para “perdão”");
    expect(RESULTADO.contagem(2, 1, "perdão")).toBe("2 versículos em 1 Passagem para “perdão”");
    expect(RESULTADO.contagem(2, 3, "perdão")).toBe("2 versículos em 3 Passagens para “perdão”");
  });

  it("os demais contares têm singular e plural", () => {
    expect(PASSAGEM.ligacoes(1)).toBe("1 ligação");
    expect(PASSAGEM.ligacoes(2)).toBe("2 ligações");
    expect(PASSAGEM.votos(1)).toBe("1 voto");
    expect(PASSAGEM.votos(2)).toBe("2 votos");
    expect(NO.contagem(1)).toBe("1 Passagem ligada");
    expect(NO.contagem(2)).toBe("2 Passagens ligadas");
    expect(RESULTADO.versiculosDoGrupo(1)).toBe("1 versículo");
    expect(RESULTADO.versiculosDoGrupo(2)).toBe("2 versículos");
    expect(RESULTADO.passagens(1)).toBe("1 Passagem");
    expect(RESULTADO.passagens(2)).toBe("2 Passagens");
    expect(FILA.indicador.inferidas(1)).toBe("1 ligação inferida");
    expect(FILA.indicador.inferidas(2)).toBe("2 ligações inferidas");
    expect(FILA.indicador.revisadas(1)).toBe("1 revisada");
    expect(FILA.indicador.revisadas(2)).toBe("2 revisadas");
    expect(FILA.indicador.soNaFila(1)).toBe("1 só na fila");
    expect(FILA.indicador.soNaFila(2)).toBe("2 só na fila");
    expect(NAVEGACAO.ligacoesARevisar(1)).toBe("1 ligação a revisar");
    expect(NAVEGACAO.ligacoesARevisar(2)).toBe("2 ligações a revisar");
  });

  it("a mensagem de sucesso cita o rótulo que a ligação passa a mostrar (importado, não copiado)", () => {
    // A UI-SPEC diz "Feito. Ligação confirmada."; o contrato manda evitar "ligação confirmada" como
    // termo, então a frase diz o mesmo com o verbo no lugar do par proibido (desvio registrado no
    // resumo do plano). O rótulo de estado vem de rotulos.ts, compondo, sem repetir o texto.
    expect(FILA.sucesso.confirmada("29/11/2026")).toBe(
      "Feito. A ligação foi confirmada. Ela passa a mostrar “Revisada pelo Admin em 29/11/2026”.",
    );
    expect(FILA.sucesso.corrigida("Perdão")).toBe("Feito. Ligação corrigida. Antes: Perdão.");
    expect(FILA.sucesso.removida).toBe("Feito. Ligação removida.");
  });

  it("navegação, menu e área de administração", () => {
    expect(NAVEGACAO.itemDaFaixa).toBe("Mapa");
    expect(NAVEGACAO.destinoDeAdmin).toBe("Revisão do Mapa");
    expect(NAVEGACAO.pendenciaEmMeta(37)).toBe("37 a revisar");
    expect(NAVEGACAO.semPendencia).toBe("Nenhuma pendência");
  });

  it("a tela de busca", () => {
    expect(BUSCA.titulo).toBe("Mapa");
    expect(BUSCA.lede).toBe(
      "Procure uma palavra nos quatro evangelhos e veja como Passagens, Pessoas, Lugares, Temas e Fontes se ligam. Cada ligação diz de onde veio.",
    );
    expect(BUSCA.campo).toBe("Buscar nos evangelhos");
    expect(BUSCA.ajudaDoCampo).toBe(
      "Procure por uma palavra em português, como “perdão”. A busca ignora acentos e maiúsculas e olha o texto da Bíblia Livre em Mateus, Marcos, Lucas e João.",
    );
    expect(BUSCA.caixa).toBe("Só falas de Jesus");
    expect(BUSCA.avisoDaCaixa).toBe(
      "Marcação aproximada: a fala é marcada versículo por versículo, a partir de outra edição da Bíblia.",
    );
    expect(BUSCA.botaoBuscando).toBe("Buscando…");
    expect(BUSCA.botaoLimpar).toBe("Limpar busca");
    expect(BUSCA.botaoMostrarMais).toBe("Mostrar mais resultados");
  });

  it("a região de resultado", () => {
    expect(RESULTADO.avisoDoFiltro).toBe(
      "Marcação aproximada. As falas de Jesus são marcadas versículo por versículo, a partir de outra edição da Bíblia, e não palavra por palavra. Um versículo com fala e narração juntas aparece como “Fala parcial”.",
    );
    expect(RESULTADO.chipFalaDeJesus).toBe("Fala de Jesus (aproximada)");
    expect(RESULTADO.chipFalaParcial).toBe("Fala parcial (aproximada)");
    expect(RESULTADO.alternarPeloGrego).toBe("Agrupar pelo grego");
    expect(RESULTADO.alternarPorPassagem).toBe("Agrupar por Passagem");
    expect(RESULTADO.agrupadoPeloGrego).toBe("Agrupado pelo grego");
    expect(RESULTADO.agrupadoPorPassagem).toBe("Agrupado por Passagem");
    expect(RESULTADO.avisoDoGrego("amor")).toBe(
      "Aviso. A busca separou as palavras gregas por trás de “amor”. A associação entre a palavra em português e o lema grego foi proposta por IA e não foi revisada por pessoa.",
    );
    expect(RESULTADO.irParaOGrupo).toBe("Ir para o grupo");
    expect(RESULTADO.outrosVersiculos).toBe("Outros versículos");
    expect(RESULTADO.semDistincao).toBe("Sem distinção grega para esta palavra.");
    expect(RESULTADO.emDoisGrupos("philéō")).toBe("Aparece também no grupo “philéō”.");
    expect(RESULTADO.semGregoCritico).toBe(
      "Este versículo não consta do texto grego crítico usado; por isso não entra em nenhum grupo grego.",
    );
    expect(RESULTADO.passagemDoVersiculo("A multiplicação dos pães")).toBe(
      "Passagem: A multiplicação dos pães",
    );
    expect(RESULTADO.explorar).toBe("Explorar o Mapa");
    expect(RESULTADO.pessoas(2)).toBe("Pessoas (2)");
    expect(RESULTADO.lugares(3)).toBe("Lugares (3)");
    expect(RESULTADO.temas(4)).toBe("Temas (4)");
    expect(RESULTADO.semResultado).toBe("Nenhum versículo encontrado");
    expect(RESULTADO.semResultadoDescricao).toBe(
      "Tente outra palavra ou uma parte dela. A busca ignora acentos e maiúsculas e olha os quatro evangelhos na Bíblia Livre.",
    );
    expect(RESULTADO.semResultadoAcao).toBe("Limpar busca");
    expect(RESULTADO.semFalas).toBe("Nenhuma fala de Jesus com esta palavra");
    expect(RESULTADO.semFalasDescricao).toBe(
      "Desmarque “Só falas de Jesus” para ver todos os versículos que a trazem.",
    );
    expect(RESULTADO.semFalasAcao).toBe("Mostrar todos os versículos");
    expect(RESULTADO.termoVazio).toBe("Escreva uma palavra para buscar.");
    expect(RESULTADO.erro).toBe("Erro. Não conseguimos buscar agora. Tente de novo.");
    expect(RESULTADO.erroAcao).toBe("Tentar de novo");
    expect(RESULTADO.offline).toBe("Sem conexão. A busca precisa de internet.");
  });

  it("a Passagem e o painel de ligações", () => {
    expect(PASSAGEM.voltar).toBe("Voltar ao Mapa");
    expect(PASSAGEM.eyebrow).toBe("Passagem");
    expect(PASSAGEM.verLigacoes).toBe("Ver ligações desta Passagem");
    expect(PASSAGEM.tituloDoPainel).toBe("Ligações desta Passagem");
    expect(PASSAGEM.irParaOGrupo).toBe("Ir para o grupo");
    expect(PASSAGEM.grupos).toEqual({
      paralelas: "Paralelas",
      referenciasCruzadas: "Referências cruzadas",
      pessoas: "Pessoas",
      lugares: "Lugares",
      temas: "Temas",
      fontes: "Fontes",
    });
    expect(PASSAGEM.natureza).toEqual({
      paralelas: "Passagens de outros evangelhos que contam o mesmo episódio.",
      referenciasCruzadas:
        "Passagens que leitores e editores ligaram a esta, por tema ou por palavra. Nem sempre contam o mesmo episódio.",
      pessoas: "Pessoas que aparecem nesta Passagem.",
      lugares: "Lugares que aparecem nesta Passagem.",
      temas: "Temas que passam por esta Passagem. Foram inferidos por IA.",
      fontes: "Fontes do Acervo que citam esta Passagem.",
    });
    expect(PASSAGEM.mesmoEvento("Jesus alimenta a multidão")).toBe(
      "Mesmo evento: Jesus alimenta a multidão",
    );
    expect(PASSAGEM.mostrarTodas(2, "Paralelas")).toBe("Mostrar todas as 2 Paralelas");
    expect(PASSAGEM.mostrarMais(2)).toBe("Mostrar mais 2");
    expect(PASSAGEM.vazio).toBe("Nenhuma ligação extraída para esta Passagem");
    expect(PASSAGEM.vazioDescricao).toBe(
      "Ainda não há ligação conhecida para este trecho. Você pode ler o texto acima ou voltar ao Mapa.",
    );
    expect(PASSAGEM.vazioAcao).toBe("Voltar ao Mapa");
    expect(PASSAGEM.somenteInferidas).toBe(
      "Aviso. Nenhuma ligação extraída para esta Passagem. As ligações abaixo foram inferidas por IA.",
    );
    expect(PASSAGEM.erroDeCarga).toBe(
      "Erro. Não conseguimos carregar as ligações desta Passagem. Tente de novo.",
    );
    expect(PASSAGEM.erroDeCargaAcao).toBe("Tentar de novo");
  });

  it("o nó de Pessoa, Lugar, Tema ou Fonte", () => {
    expect(NO.eyebrows).toEqual({ pessoa: "Pessoa", lugar: "Lugar", tema: "Tema", fonte: "Fonte" });
    expect(NO.avisoDeTema).toBe(
      "Aviso. Este Tema foi inferido por IA. Cada ligação abaixo diz se uma pessoa já a revisou.",
    );
    expect(NO.abrirAFonte).toBe("Abrir a Fonte no Acervo");
    expect(NO.explicacaoDoDesenho(40)).toBe(
      "O desenho mostra as 40 ligações mais fortes; a lista mostra todas.",
    );
    expect(NO.vazio).toBe("Nenhuma ligação para mostrar");
    expect(NO.vazioDescricao).toBe("As ligações deste nó foram removidas ou ainda não existem.");
    expect(NO.vazioAcao).toBe("Voltar ao Mapa");
    expect(NO.mostrarMais(40)).toBe("Mostrar mais 40");
    expect(NO.mostrarMais(5)).toBe("Mostrar mais 5");
    expect(NO.mostrarMais(300)).toBe("Mostrar mais 40");
  });

  it("a visão e o desenho", () => {
    expect(DESENHO.titulo).toBe("Visão das ligações");
    expect(DESENHO.verEmLista).toBe("Ver em lista");
    expect(DESENHO.verDesenho).toBe("Ver desenho");
    expect(DESENHO.anunciandoLista).toBe("Mostrando a lista");
    expect(DESENHO.anunciandoDesenho).toBe("Mostrando o desenho");
    expect(DESENHO.carregando).toBe("Carregando o desenho…");
    expect(DESENHO.ampliar).toBe("Ampliar");
    expect(DESENHO.reduzir).toBe("Reduzir");
    expect(DESENHO.centralizar).toBe("Centralizar o desenho");
    expect(DESENHO.gestoDeToque).toBe("Use dois dedos para mover o desenho");
    expect(DESENHO.gestoDoTeclado).toBe("Use Ctrl e a roda do mouse para ampliar");
    expect(DESENHO.gestoDuplo).toBe(
      "Dois dedos movem e ampliam o desenho. Com um dedo, a página rola.",
    );
    expect(DESENHO.nomeDoCanvas("Pilatos")).toBe(
      "Desenho das ligações de Pilatos. A lista abaixo traz as mesmas ligações.",
    );
    expect(DESENHO.lista(40)).toBe(
      "O desenho mostra as 40 ligações mais fortes; a lista abaixo mostra as mesmas, e a visão em lista mostra todas.",
    );
    expect(DESENHO.detalheSelecionado("Pilatos")).toBe("Pilatos selecionado");
    expect(DESENHO.detalheAbrir("Pilatos")).toBe("Abrir Pilatos");
    expect(DESENHO.semWebGl).toBe(
      "Atenção. Este aparelho não conseguiu abrir o desenho. A lista mostra as mesmas ligações.",
    );
    expect(DESENHO.semWebGlDescricao).toBe("O desenho não abre neste aparelho.");
    expect(DESENHO.falhaDeCarga).toBe(
      "Atenção. Não conseguimos carregar o desenho. A lista mostra as mesmas ligações.",
    );
    expect(DESENHO.falhaDeCargaAcao).toBe("Tentar de novo");
    expect(DESENHO.contextoPerdido).toBe(
      "Atenção. O aparelho interrompeu o desenho. A lista mostra as mesmas ligações.",
    );
    expect(DESENHO.contextoPerdidoAcao).toBe("Abrir o desenho de novo");
  });

  it("a fila de revisão do Admin", () => {
    expect(FILA.titulo).toBe("Revisão do Mapa");
    expect(FILA.precisaoDosTemas.visiveis(85, 3)).toBe(
      "Temas para os Estudantes: visíveis. Precisão estimada em 85%, em amostra de 3 ligações, estimativa por IA e não por pessoa.",
    );
    expect(FILA.precisaoDosTemas.ocultos(84)).toBe(
      "Temas para os Estudantes: ocultos. Precisão estimada em 84%, abaixo de 85%.",
    );
    expect(FILA.filtros.estadoDaRevisao).toBe("Estado da revisão");
    expect(FILA.filtros.pendentes(2)).toBe("Pendentes (2)");
    expect(FILA.filtros.confirmadas(2)).toBe("Confirmadas (2)");
    expect(FILA.filtros.corrigidas(2)).toBe("Corrigidas (2)");
    expect(FILA.filtros.removidas(2)).toBe("Removidas (2)");
    expect(FILA.filtros.todas(2)).toBe("Todas (2)");
    expect(FILA.filtros.tipoDeLigacao).toBe("Tipo de ligação");
    expect(FILA.filtros.todos).toBe("Todos");
    expect(FILA.filtros.temas).toBe("Temas");
    expect(FILA.filtros.paralelas).toBe("Paralelas");
    expect(FILA.visibilidade.aparece).toBe("Aparece para os Estudantes");
    expect(FILA.visibilidade.soNaFila).toBe("Só na fila, os Estudantes não veem");
    expect(FILA.estados.pendente).toBe("Pendente");
    expect(FILA.estados.confirmadaEm("29/11/2026")).toBe("Confirmada em 29/11/2026");
    expect(FILA.estados.corrigidaEm("29/11/2026")).toBe("Corrigida em 29/11/2026");
    expect(FILA.estados.removidaEm("29/11/2026")).toBe("Removida em 29/11/2026");
    expect(FILA.conteudo.passagemDeOrigem).toBe("Passagem de origem");
    expect(FILA.conteudo.abrirAPassagem).toBe("Abrir a Passagem");
    expect(FILA.conteudo.temaProposto("Perdão")).toBe("Tema proposto: Perdão");
    expect(FILA.conteudo.passagemParalelaProposta("Lc 9:10-17")).toBe(
      "Passagem paralela proposta: Lc 9:10-17",
    );
    expect(FILA.conteudo.modeloAPropos("Perdão")).toBe("Modelo A propôs: Perdão.");
    expect(FILA.conteudo.modeloBPropos("Batismo")).toBe("Modelo B propôs: Batismo.");
    expect(FILA.acoes.salvarCorrecao).toBe("Salvar correção");
    expect(FILA.acoes.cancelarCorrecao).toBe("Cancelar correção");
    expect(FILA.acoes.mostrarMais).toBe("Mostrar mais ligações");
    expect(FILA.correcao.buscarTema).toBe("Buscar Tema");
    expect(FILA.correcao.novoTema).toBe("Novo Tema");
    expect(FILA.correcao.nenhumEncontrado("perd")).toBe("Nenhum Tema encontrado para “perd”");
    expect(FILA.correcao.passagemDeDestino).toBe("Passagem de destino");
    expect(FILA.correcao.dicaDePassagem).toBe("Escreva uma Passagem como “Lc 9:10-17”.");
    expect(FILA.correcao.foraDosEvangelhos).toBe("Esta Passagem não está nos evangelhos.");
    expect(FILA.dialogoDeRemocao.titulo).toBe("Remover esta ligação?");
    expect(FILA.dialogoDeRemocao.corpo).toBe(
      "A ligação deixa de aparecer para os Estudantes e uma nova carga não a traz de volta. O registro fica guardado no painel. Não há como desfazer pelo painel.",
    );
    expect(FILA.dialogoDeRemocao.remover).toBe("Remover ligação");
    expect(FILA.dialogoDeRemocao.cancelar).toBe("Cancelar");
    expect(FILA.segundoFatorVencido).toBe(
      "Erro. Sua verificação em duas etapas venceu. Confirme de novo para revisar a ligação.",
    );
    expect(FILA.segundoFatorAcao).toBe("Confirmar o segundo fator");
    expect(FILA.mudouDepoisDeAberta).toBe(
      "Atenção. Esta ligação mudou depois que você a abriu. Nada foi alterado. Recarregue a fila.",
    );
    expect(FILA.mudouDepoisDeAbertaAcao).toBe("Recarregar a fila");
    expect(FILA.revisaoMaisRecente).toBe(
      "Atenção. Esta ligação já tem uma revisão mais recente. Nada foi alterado. Recarregue a fila.",
    );
    expect(FILA.revisaoMaisRecenteAcao).toBe("Recarregar a fila");
    expect(FILA.erroDeServidor).toBe("Erro. Não conseguimos salvar a revisão. Tente de novo.");
    expect(FILA.erroDeServidorAcao).toBe("Tentar de novo");
    expect(FILA.vazio).toBe("Nenhuma ligação à espera de revisão");
    expect(FILA.vazioDescricao).toBe(
      "Quando a carga trouxer ligações inferidas, elas aparecem aqui.",
    );
    expect(FILA.filtroSemResultado).toBe("Nenhuma ligação neste filtro");
    expect(FILA.erroDeCarga).toBe("Erro. Não conseguimos carregar a fila. Tente de novo.");
  });

  it("os acréscimos de créditos", () => {
    expect(CREDITOS.secao).toBe("Dados do Mapa");
    expect(CREDITOS.usadoEm).toBe("Mapa");
  });

  it("nenhum texto tem exclamação, termo evitado, grego ou ano fora de data de revisão", () => {
    expect(TODAS_AS_STRINGS.length).toBeGreaterThan(100);
    for (const texto of TODAS_AS_STRINGS) {
      const rotulo = JSON.stringify(texto.slice(0, 40));
      expect(texto, rotulo).not.toContain("!");
      const minusculas = texto.toLowerCase();
      for (const termo of TERMOS_A_EVITAR) expect(minusculas, rotulo).not.toContain(termo);
      expect(BLOCO_GREGO.test(texto), rotulo).toBe(false);
      expect(TAG_COMO_PALAVRA.test(texto), rotulo).toBe(false);
      expect(ANO.test(texto.replace(DATA_DE_REVISAO, "")), rotulo).toBe(false);
    }
  });
});
