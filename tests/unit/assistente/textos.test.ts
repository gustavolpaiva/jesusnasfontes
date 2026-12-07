import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as consentimentoOrigem from "@/modules/assistente/texto-de-consentimento";
import * as criseOrigem from "@/modules/assistente/texto-de-crise";
import {
  CONSENTIMENTO,
  COTA,
  CRISE,
  DESLIGADO,
  GANCHO_DE_PROPOSTA,
  INDISPONIVEL,
  OCUPADO,
  OFERTA_DE_PROPOSTA_ATIVA,
  PESSOAL,
  RESPOSTA,
  ROTA_DA_PROPOSTA,
  ROTULO_DE_IA,
  SEM_FONTE,
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
} from "@/modules/assistente/textos";

// Os textos de apresentação do Assistente (plano 04-18a; ASST-04, ASST-06, ASST-07, ASST-09, ASST-10; AD-01, AD-03; T-04-128): cada
// estado fala por constantes DAQUI (uma ocorrência de cada frase em `src`), o PROVISÓRIO da crise vem da origem e é REEXPORTADO sem
// duplicar, e o do consentimento fica SÓ na origem (texto-de-consentimento, território de servidor: o hash exige node:crypto e não
// pode alcançar o bundle do cliente — correção pos-Codex da ALTA deste plano). Nenhum texto de estado cita provedor, endereço nem
// e-mail: o Estudante não vê quem é o motor (a exceção é o texto do consentimento, do plano 04-18b, que nomeia o provedor por
// obrigação de transparência).

const RAIZ = join(__dirname, "..", "..", "..");
const FONTE_DO_MODULO = readFileSync(
  join(RAIZ, "src", "modules", "assistente", "textos.ts"),
  "utf8",
);

/** Todos os valores em texto de um objeto de constantes, em profundidade (tradicoes etc.). */
function valoresDeTexto(objeto: object): string[] {
  const achados: string[] = [];
  for (const valor of Object.values(objeto)) {
    if (typeof valor === "string") achados.push(valor);
    else if (typeof valor === "object" && valor !== null) achados.push(...valoresDeTexto(valor));
  }
  return achados;
}

/** As frases com número que as funções dos objetos compõem com entradas representativas. */
const FRASES_COM_NUMERO = [
  COTA.usadas(5, 10),
  INDISPONIVEL.comHora("21:00"),
  SEM_FONTE.retiradas(3),
  SEM_FONTE.retiradas(1),
  RESPOSTA.parcial(3),
  RESPOSTA.parcial(1),
];

const TEXTOS_DE_ESTADO = [
  ...valoresDeTexto(CONSENTIMENTO),
  ...valoresDeTexto(CRISE),
  ...valoresDeTexto(DESLIGADO),
  ...valoresDeTexto(COTA),
  ...valoresDeTexto(OCUPADO),
  ...valoresDeTexto(INDISPONIVEL),
  ...valoresDeTexto(SEM_FONTE),
  ...valoresDeTexto(PESSOAL),
  ...valoresDeTexto(RESPOSTA),
  ...valoresDeTexto(GANCHO_DE_PROPOSTA),
  ROTULO_DE_IA,
  ...FRASES_COM_NUMERO,
];

describe("textos de apresentação: os provisórios do dono vêm da origem, nunca duplicados", () => {
  it("o valor reexportado de crise é IDÊNTICO ao da origem (mesma referência)", () => {
    expect(TEXTO_DE_CRISE_PROVISORIO).toBe(criseOrigem.TEXTO_DE_CRISE_PROVISORIO);
    expect(TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO).toBe(
      criseOrigem.TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
    );
  });

  it("o consentimento NÃO passa por textos.ts: a origem do hash (node:crypto) fica fora do grafo do cliente", () => {
    // Correção pos-Codex da ALTA do plano 04-18a: textos.ts é importado por componentes "use client", então não pode
    // reexportar nada de texto-de-consentimento (o hash exige node:crypto). A origem continua sendo a única dona do
    // texto, da versão e do hash para o servidor (consentimento-assistente, perguntar-do-app); a classe inteira é
    // prendida por tests/unit/assistente/sem-node-no-cliente.test.ts.
    expect(consentimentoOrigem.TEXTO_DE_CONSENTIMENTO_PROVISORIO).toContain("O Admin do centro");
    expect(FONTE_DO_MODULO).not.toMatch(/from\s+["'][^"']*texto-de-consentimento["']/);
    expect(FONTE_DO_MODULO).not.toContain("HASH_DO_CONSENTIMENTO");
  });

  it("o corpo dos provisórios NÃO foi copiado para textos.ts (crise reexportada, consentimento na origem)", () => {
    expect(FONTE_DO_MODULO).toContain('from "./texto-de-crise"');
    expect(FONTE_DO_MODULO).not.toContain("Sinto muito que você esteja passando");
    expect(FONTE_DO_MODULO).not.toContain("O Admin do centro pode ler as perguntas");
  });
});

describe("textos de apresentação: o gancho da Fase 5 está ligado (05-29)", () => {
  it("OFERTA_DE_PROPOSTA_ATIVA é true e a rota é o texto fixo, sem nada da pergunta", () => {
    expect(OFERTA_DE_PROPOSTA_ATIVA).toBe(true);
    expect(GANCHO_DE_PROPOSTA.texto).toBe("Propor uma Fonte");
    expect(ROTA_DA_PROPOSTA).toBe("/acervo/propor?origem=assistente");
  });
});

describe("textos de apresentação: nenhum texto de estado cita provedor, endereço nem e-mail", () => {
  it("nenhum texto de estado contém endereço de internet ou e-mail", () => {
    for (const texto of TEXTOS_DE_ESTADO) {
      expect(texto).not.toMatch(/https?:\/\/|www\.|\.com\b|\.br\b|\.org\b|@/i);
    }
  });

  it("nenhum texto de estado contém nome de provedor nem nome de modelo (o Estudante não vê o motor)", () => {
    for (const texto of TEXTOS_DE_ESTADO) {
      expect(texto).not.toMatch(/\b(ollama|claude|cloudflare|openai|anthropic)\b/i);
    }
  });
});

describe("textos de apresentação: o que cada estado diz (UI-SPEC 'Estados do contrato')", () => {
  it("consentimento: título e frase do aviso antes da primeira pergunta", () => {
    expect(CONSENTIMENTO.titulo).toBe("Antes da primeira pergunta");
    expect(CONSENTIMENTO.frase).toBe(
      "O Assistente guarda suas perguntas por 90 dias, e o Admin pode lê-las. Leia o aviso e aceite para continuar.",
    );
  });

  it("desligado: título e frase do UI-SPEC", () => {
    expect(DESLIGADO.titulo).toBe("O Assistente está desligado");
    expect(DESLIGADO.frase).toBe(
      "Ele só fica disponível depois de passar por um teste de qualidade, e pode ser desligado a qualquer momento. Enquanto isso, procure nas Fontes pelo Acervo e pelo Mapa.",
    );
  });

  it("cota: diz a quantidade usada e que volta no começo do dia seguinte, em Brasília", () => {
    expect(COTA.titulo).toBe("Você usou todas as perguntas de hoje");
    expect(COTA.usadas(5, 10)).toBe("Você usou 5 de 10 perguntas hoje.");
    expect(COTA.reinicioAntes).toContain("amanhã");
    expect(COTA.reinicioAntes).toContain("Volta");
    expect(COTA.reinicioDepois).toContain("horário de Brasília");
  });

  it("cota sem números: a frase de esgotada para quando a contagem ainda não é dado real", () => {
    // Correção pos-Codex 2 do 04-18a: o orquestrador devolve zeros PROVISÓRIOS de cota (os reais são do plano
    // 04-26a); a tela não escreve "0 de 0" — diz que a cota esgotou, sem número que não seja dado real.
    expect(COTA.esgotada).toBe("Não é possível perguntar mais hoje.");
    // Sem número e sem ponto de exclamação (tom do UI-SPEC: curto, sem promessa).
    expect(COTA.esgotada).not.toMatch(/\d/);
    expect(COTA.esgotada).not.toContain("!");
  });

  it("ocupado: a frase do UI-SPEC, sem hora", () => {
    expect(OCUPADO.frase).toBe(
      "O Assistente está atendendo outras perguntas. Tente de novo em instantes.",
    );
  });

  it("indisponível sem hora não promete hora nenhuma (nenhum dígito, nenhum 'às')", () => {
    expect(INDISPONIVEL.semHora).toBe(
      "O Assistente está indisponível agora. Tente mais tarde. As Fontes continuam no Acervo e no Mapa.",
    );
    expect(INDISPONIVEL.semHora).not.toMatch(/\d|às /);
  });

  it("indisponível com hora diz a hora de volta em Brasília (a hora entra formatada)", () => {
    expect(INDISPONIVEL.comHora("21:00")).toBe(
      "O Assistente chegou ao limite de uso de hoje e volta às 21:00 (horário de Brasília).",
    );
  });

  it("sem fonte: título, frase e a contagem das retiradas em meta", () => {
    expect(SEM_FONTE.titulo).toBe("O Acervo ainda não tem Fonte para isso");
    expect(SEM_FONTE.frase).toBe(
      "O Assistente só responde com o que está nas Fontes, e nenhuma delas sustenta uma resposta a esta pergunta.",
    );
    expect(SEM_FONTE.retiradas(1)).toBe("1 afirmação proposta foi retirada.");
    expect(SEM_FONTE.retiradas(3)).toBe("3 afirmações propostas foram retiradas.");
  });

  it("pessoal: aviso fixo, rótulo das divergências, frase honesta e a decisão do Estudante", () => {
    expect(PESSOAL.aviso).toContain("Esta é uma pergunta pessoal");
    expect(PESSOAL.aviso).toContain("a decisão é sua, não do Assistente");
    expect(PESSOAL.divergencias).toBe("Onde as tradições divergem");
    expect(PESSOAL.divergenciasMeta).toBe("Conteúdo escrito pelo centro, não pelo Assistente");
    expect(PESSOAL.semLeitura).toBe("O Acervo ainda não tem Leitura confessional sobre isso.");
    expect(PESSOAL.decisao).toBe("A decisão é sua.");
    expect(PESSOAL.tradicoes.catolica).toBe("Católica");
    expect(PESSOAL.tradicoes.ortodoxa).toBe("Ortodoxa");
    expect(PESSOAL.tradicoes.protestante).toBe("Protestante");
  });

  it("resposta: o rótulo de IA do UI-SPEC, sem a palavra 'verificada'", () => {
    expect(ROTULO_DE_IA).toBe("Escrito por IA e conferido contra o trecho citado.");
    expect(ROTULO_DE_IA).not.toContain("verificada");
    expect(RESPOSTA.titulo).toBe("Resposta");
    expect(RESPOSTA.parcial(1)).toBe(
      "1 afirmação proposta foi retirada porque nenhuma Fonte do Acervo a sustentou.",
    );
    expect(RESPOSTA.parcial(3)).toBe(
      "3 afirmações propostas foram retiradas porque nenhuma Fonte do Acervo as sustentou.",
    );
  });

  it("crise: título e a linha de que a mensagem não foi guardada (o texto em si é do dono)", () => {
    expect(CRISE.titulo).toBe("Você não está sozinho");
    expect(CRISE.naoGuardada).toBe("Esta mensagem não foi guardada.");
    expect(CRISE.marcaProvisoria).toBe("Texto provisório, aguardando o dono");
  });
});
