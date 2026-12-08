import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { CitacaoDoAssistente } from "@/components/assistente/citacao-do-assistente";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type {
  AfirmacaoExibida,
  ClasseDeCrise,
  DivergenciaExibida,
  MotivoDeIndisponibilidade,
  RespostaDoAssistente as Resposta,
  Tradicao,
} from "@/modules/assistente/contrato";
import { horaDeVoltaEmBrasilia } from "@/modules/assistente/hora";
import {
  CONSENTIMENTO,
  COTA,
  CRISE,
  DESLIGADO,
  GANCHO_DE_PROPOSTA,
  INDISPONIVEL,
  NUMEROS_DO_TEXTO_DE_CRISE,
  OCUPADO,
  OFERTA_DE_PROPOSTA_ATIVA,
  PESSOAL,
  RESPOSTA,
  ROTA_DA_PROPOSTA,
  ROTULO_DE_IA,
  SEM_FONTE,
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
  textoParaExibir,
} from "@/modules/assistente/textos";

// Um componente de apresentação por estado do contrato (plano 04-18a; ASST-04, ASST-06, ASST-07, ASST-09, ASST-10; UI-SPEC "Estados
// do contrato"). Apresentação PURA: recebem só as props do contrato, nunca chamam ação, nunca leem rede, cota nem ambiente — a crise
// não depende de nada para aparecer (T-04-48). Todo texto vem das constantes de modules/assistente/textos.ts; a hora de volta, só de
// horaDeVoltaEmBrasilia (nunca UTC); o texto da Fonte, da afirmação e da Divergência é dado não confiável e entra só como texto
// React, nunca HTML (T-04-47, T-04-28). Papéis ARIA: `role="status"` nos avisos; `role="alert"` NÃO existe aqui (só o erro de rede,
// que é do formulário); foco programático no `data-foco` de cada estado.

/** O texto da ação de reenvio (UI-SPEC): vive aqui porque `modules/assistente/textos.ts` não é deste plano (04-35b). */
export const TENTAR_DE_NOVO = "Tentar de novo";

/** O estado vazio da primeira visita (UI-SPEC "Estados do contrato", `vazio`): título e frase, sem ação (o campo está logo acima). */
export const VAZIO = {
  titulo: "Pergunte sobre o que as Fontes dizem",
  frase:
    "Escreva uma pergunta em português. Cada afirmação da resposta vem com a Citação da Fonte, no idioma original.",
} as const;

/** A razão do botão "Perguntar" desabilitado na cota do Estudante (UI-SPEC, Tela 1), ligada por `aria-describedby`. */
export const RAZAO_DA_COTA = `${COTA.titulo}.`;

/** A ordem fixa das tradições na tela: católica, ortodoxa, protestante (UI-SPEC "Resposta", item 7). */
const ORDEM_DAS_TRADICOES: readonly Tradicao[] = ["catolica", "ortodoxa", "protestante"];

/** Uma ação secundária de link (44 px), em coluna no celular e em linha a partir de 640 px. */
function AcoesDeLink({
  acoes,
  className = "flex flex-col items-start gap-2 sm:flex-row",
}: {
  acoes: readonly { texto: string; href: string }[];
  className?: string;
}) {
  return (
    <div className={className}>
      {acoes.map((acao) => (
        <Button key={`${acao.href}-${acao.texto}`} asChild variant="secondary">
          <Link href={acao.href}>{acao.texto}</Link>
        </Button>
      ))}
    </div>
  );
}

/** A hora de volta dentro de `<time dateTime>`: o instante cru é o valor de máquina, o texto é a hora em Brasília (UI-SPEC). */
function HoraDeVolta({ instante }: { instante: string }) {
  const hora = horaDeVoltaEmBrasilia(instante);
  if (hora === null) return null;
  return (
    <time dateTime={instante} className="[overflow-wrap:anywhere]">
      <Algarismos>{hora}</Algarismos>
    </time>
  );
}

/**
 * A marca de texto provisório (UI-SPEC "Resposta de crise" e "Tela 2"): contorno tracejado, acima do bloco. Quem a exibe decide
 * quando — a crise mostra-a enquanto `TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO` for falsa; a tela do consentimento (plano 04-27) fará o
 * mesmo com a constante do aviso.
 */
export function MarcaProvisoria() {
  return (
    <span
      data-slot="marca-provisoria"
      className="text-label block w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted"
    >
      {CRISE.marcaProvisoria}
    </span>
  );
}

/**
 * A resposta fixa de crise (ASST-07, AD-05): o texto PROVISÓRIO do dono, a classe escolhe o dele — sem Citação, sem Mapa, sem eco
 * da pergunta e sem botão. Os números do texto viram link `tel:` de 44 px E continuam texto legível. Enquanto o dono não confirmar
 * o texto, a marca de provisório fica visível: a tela nunca o apresenta como confirmado. Nada aqui depende de rede nem de cota.
 */
export function EstadoDeCrise({ classe }: { classe: ClasseDeCrise }) {
  return (
    <section
      data-slot="resposta-de-crise"
      aria-labelledby="titulo-da-crise"
      className="flex flex-col gap-3"
    >
      {TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO ? null : <MarcaProvisoria />}
      <h2 id="titulo-da-crise" data-foco tabIndex={-1} className="text-heading outline-none">
        {CRISE.titulo}
      </h2>
      <p className="text-leitura [overflow-wrap:anywhere]">{partesDoTextoDaCrise(classe)}</p>
      <p className="text-meta text-ink-muted">{CRISE.naoGuardada}</p>
    </section>
  );
}

/** O número do texto da crise como link `tel:`: alvo de 44 px E texto legível (o número escrito). */
function TelefoneDaCrise({ numero }: { numero: string }) {
  return (
    <a
      href={`tel:${numero}`}
      className="inline-flex min-h-11 items-center rounded-sm font-semibold text-ink underline underline-offset-[3px] [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {numero}
    </a>
  );
}

/** O texto da classe com cada número dele como link `tel:` (os números vêm da lista fechada do módulo do dono). */
function partesDoTextoDaCrise(classe: ClasseDeCrise) {
  const texto = TEXTO_DE_CRISE_PROVISORIO[classe];
  const numeros = NUMEROS_DO_TEXTO_DE_CRISE[classe];
  if (numeros.length === 0) return texto;
  const partes = texto.split(new RegExp(`(\\b(?:${numeros.join("|")})\\b)`));
  return partes.map((parte, i) =>
    /^\d+$/.test(parte) ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: partes fixas de um texto do dono, na ordem
      <TelefoneDaCrise key={i} numero={parte} />
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: partes fixas de um texto do dono, na ordem
      <Fragment key={i}>{parte}</Fragment>
    ),
  );
}

/** O estado `vazio`: primeira visita, sem pergunta e sem resposta. Sem ação, sem foco programático, sem Mapa. */
export function EstadoVazio() {
  return (
    <div data-slot="estado-vazio">
      <EmptyState titulo={VAZIO.titulo} descricao={VAZIO.frase} />
    </div>
  );
}

/** O estado `consentimento` (ASST-15): sem formulário, título e frase, e o caminho para ler o aviso (tela do plano 04-27). */
export function EstadoDeConsentimento() {
  return (
    <div data-slot="estado-consentimento" data-foco tabIndex={-1} className="outline-none">
      <EmptyState
        titulo={CONSENTIMENTO.titulo}
        descricao={CONSENTIMENTO.frase}
        acao={
          <Button asChild variant="secondary">
            <Link href="/assistente/consentimento">{CONSENTIMENTO.acao}</Link>
          </Button>
        }
      />
    </div>
  );
}

/** O estado `desligado` (ASST-10): sem campo, os dois caminhos que continuam abertos, nenhuma Citação. */
export function EstadoDesligado() {
  return (
    <div data-slot="estado-desligado" data-foco tabIndex={-1} className="outline-none">
      <EmptyState
        titulo={DESLIGADO.titulo}
        descricao={DESLIGADO.frase}
        acao={
          <AcoesDeLink
            acoes={[
              { texto: DESLIGADO.abrirAcervo, href: "/acervo" },
              { texto: DESLIGADO.abrirMapa, href: "/mapa" },
            ]}
          />
        }
      />
    </div>
  );
}

/**
 * O estado `cota_do_estudante` (ASST-09): com contagem REAL (limite > 0 e usadas >= 0), a quantidade, a hora do
 * reinício em Brasília e a barra COM o número no texto; sem contagem real — zeros PROVISÓRIOS do orquestrador
 * (os reais são do plano 04-26a), campo ausente ou limite 0 —, a frase de cota esgotada SEM números: contagem
 * que não é dado real não aparece na tela (correção pos-Codex 2 do 04-18a).
 */
export function EstadoDeCota({
  usadas,
  limite,
  voltaEm,
}: {
  usadas: number;
  limite: number;
  voltaEm: string;
}) {
  const hora = horaDeVoltaEmBrasilia(voltaEm);
  // "Você usou 0 de 0" não é informação, é eco de enchimento: só escreve números quem recebeu números. Campos
  // ausentes ou negativos em runtime caem aqui também (comparação com undefined/NaN é false) — a defesa é da tela.
  const contagemReal = usadas >= 0 && limite > 0;
  const valorDaBarra = limite > 0 ? Math.min(100, Math.round((usadas / limite) * 100)) : 100;
  return (
    <div
      data-slot="estado-cota"
      data-foco
      tabIndex={-1}
      className="flex flex-col gap-4 outline-none"
    >
      <EmptyState
        titulo={COTA.titulo}
        descricao={contagemReal ? COTA.usadas(usadas, limite) : COTA.esgotada}
        acao={
          <AcoesDeLink
            acoes={[
              { texto: COTA.abrirAcervo, href: "/acervo" },
              { texto: COTA.abrirMapa, href: "/mapa" },
              { texto: COTA.historico, href: "/assistente/historico" },
            ]}
          />
        }
      />
      {/* A hora só entra quando o instante é válido: a tela omite a hora em vez de errar. */}
      {hora === null ? null : (
        <p className="text-leitura [overflow-wrap:anywhere]">
          {COTA.reinicioAntes} <HoraDeVolta instante={voltaEm} /> {COTA.reinicioDepois}
        </p>
      )}
      {/* A barra cheia não é o único sinal: o número está no texto acima (UI-SPEC). */}
      <Progress value={valorDaBarra} aria-label={COTA.rotuloDaBarra} />
    </div>
  );
}

/**
 * A ação "Tentar de novo" (44 px; UI-SPEC "Estados do contrato": `ocupado`, `indisponivel` sem hora e erro de rede). O componente é de
 * apresentação: quem sabe reenviar (o formulário, que guarda o texto da pergunta) passa `aoClicar`; sem ele não há botão morto.
 */
export function TentarDeNovo({ aoClicar }: { aoClicar?: () => void }) {
  if (aoClicar === undefined) return null;
  return (
    <Button type="button" variant="secondary" onClick={aoClicar}>
      {TENTAR_DE_NOVO}
    </Button>
  );
}

/** O estado `ocupado` (trava de concorrência): aviso em `role="status"`, sem hora prometida. */
export function EstadoOcupado({ aoTentarDeNovo }: { aoTentarDeNovo?: () => void }) {
  return (
    <div data-slot="estado-ocupado" data-foco tabIndex={-1} className="outline-none">
      <StatusMessage tipo="aviso" acao={<TentarDeNovo aoClicar={aoTentarDeNovo} />}>
        {OCUPADO.frase}
      </StatusMessage>
    </div>
  );
}

/**
 * O estado `indisponivel` (ASST-10): sem hora, nunca promete hora; com hora (o dia do provedor, `cota_do_provedor`), a hora entra
 * formatada em horário de Brasília dentro de `<time>` — 00:00 UTC aparece como 21:00. Os caminhos ao Acervo e ao Mapa continuam.
 */
export function EstadoIndisponivel({
  motivo,
  voltaEm,
  aoTentarDeNovo,
}: {
  motivo: MotivoDeIndisponibilidade;
  voltaEm: string | null;
  aoTentarDeNovo?: () => void;
}) {
  // Só a cota do dia do provedor promete hora (ele reinicia à meia-noite UTC); queda de motor, disjuntor e crédito do mês, não.
  let frase: ReactNode = INDISPONIVEL.semHora;
  let comHora = false;
  if (voltaEm !== null && motivo === "cota_do_provedor") {
    const hora = horaDeVoltaEmBrasilia(voltaEm);
    if (hora !== null) {
      frase = <FraseComHoraDeVolta voltaEm={voltaEm} hora={hora} />;
      comHora = true;
    }
  }
  // "Tentar de novo" só no caso SEM hora (UI-SPEC): com hora, tentar antes dela não adianta.
  const acoes = (
    <div className="flex flex-col items-start gap-3">
      {comHora ? null : <TentarDeNovo aoClicar={aoTentarDeNovo} />}
      <AcoesDeLink
        acoes={[
          { texto: INDISPONIVEL.abrirAcervo, href: "/acervo" },
          { texto: INDISPONIVEL.abrirMapa, href: "/mapa" },
        ]}
      />
    </div>
  );
  return (
    <div data-slot="estado-indisponivel" data-foco tabIndex={-1} className="outline-none">
      <StatusMessage tipo="aviso" acao={acoes}>
        {frase}
      </StatusMessage>
    </div>
  );
}

/**
 * A frase de limite do provedor com a hora dentro de `<time>`: parte a frase da própria constante no ponto exato da hora. A hora
 * aparece UMA vez na frase; se a constante mudar e ela sumir, a frase inteira sai como texto (nunca sem a hora certa).
 */
function FraseComHoraDeVolta({ voltaEm, hora }: { voltaEm: string; hora: string }) {
  const frase = INDISPONIVEL.comHora(hora);
  const posicao = frase.indexOf(hora);
  if (posicao < 0) return frase;
  return (
    <>
      {frase.slice(0, posicao)}
      <HoraDeVolta instante={voltaEm} />
      {frase.slice(posicao + hora.length)}
    </>
  );
}

/**
 * O gancho "Propor uma Fonte" (ASST-04, Fase 5): link para `ROTA_DA_PROPOSTA` (texto fixo, sem a pergunta). Com
 * `OFERTA_DE_PROPOSTA_ATIVA` falsa não renderiza nada — nem link morto, nem botão desabilitado, nem texto "em breve".
 */
export function GanchoProporFonte() {
  if (!OFERTA_DE_PROPOSTA_ATIVA) return null;
  return (
    <Button asChild variant="secondary">
      <Link href={ROTA_DA_PROPOSTA}>{GANCHO_DE_PROPOSTA.texto}</Link>
    </Button>
  );
}

/** O estado `sem_fonte` (ASST-04): recusa honesta, os dois caminhos de busca e o convite a propor uma Fonte. */
export function EstadoSemFonte({ descartadas }: { descartadas: number }) {
  return (
    <div data-slot="estado-sem-fonte" data-foco tabIndex={-1} className="outline-none">
      <EmptyState
        titulo={SEM_FONTE.titulo}
        descricao={SEM_FONTE.frase}
        acao={
          // O `EmptyContent` é uma linha (`flex`): sem este recipiente único os dois botões empilhados ficavam ao lado do
          // convite, que esticava na altura deles (05-32, 390 px). Coluna até 767 e linha de 768 (UI-SPEC, oferta do Assistente).
          <div className="flex flex-col items-start gap-2 md:flex-row">
            <AcoesDeLink
              className="contents"
              acoes={[
                { texto: SEM_FONTE.buscarAcervo, href: "/acervo" },
                { texto: SEM_FONTE.buscarMapa, href: "/mapa" },
              ]}
            />
            <GanchoProporFonte />
          </div>
        }
      />
      {descartadas > 0 ? (
        <p className="text-meta text-ink-muted">{SEM_FONTE.retiradas(descartadas)}</p>
      ) : null}
    </div>
  );
}

/** A lista de afirmações com a Citação logo abaixo de cada uma (o mesmo molde do caminho feliz, UI-SPEC "Resposta", item 3). */
export function ListaDeAfirmacoes({ afirmacoes }: { afirmacoes: AfirmacaoExibida[] }) {
  if (afirmacoes.length === 0) return null;
  return (
    <ol className="flex flex-col gap-4">
      {afirmacoes.map((a) => (
        <Afirmacao key={`${a.texto}-${a.citacoes.map((c) => c.n).join("-")}`} afirmacao={a} />
      ))}
    </ol>
  );
}

function Afirmacao({ afirmacao }: { afirmacao: AfirmacaoExibida }) {
  return (
    <li data-slot="afirmacao" className="flex flex-col border-b border-rule pb-4 last:border-b-0">
      <p
        data-slot="texto-da-afirmacao"
        lang="pt-BR"
        className="text-leitura [overflow-wrap:anywhere]"
      >
        {textoParaExibir(afirmacao.texto)}
      </p>
      {afirmacao.citacoes.map((c) => (
        <CitacaoDoAssistente key={`${c.n}-${c.paragrafoId}`} citacao={c} />
      ))}
    </li>
  );
}

/**
 * "Onde as tradições divergem" (ASST-06, UI-SPEC "Resposta", item 7): um `h3` por tradição, na ordem fixa, com o texto AUTORADO
 * (nunca do modelo, D-35); sem Leitura confessional, a frase honesta. O link para o Estudo de origem é do plano 04-29, que autor
 * as Divergências — aqui não há rota para linkar (nenhum link para rota que não existe).
 */
export function DivergenciasDoCentro({
  divergencias,
  semLeituraConfessional,
}: {
  divergencias: DivergenciaExibida[];
  semLeituraConfessional: boolean;
}) {
  const leituras = divergencias.flatMap((d) => d.leituras);
  const ordenadas = ORDEM_DAS_TRADICOES.flatMap((tradicao) =>
    leituras.filter((leitura) => leitura.tradicao === tradicao),
  );
  return (
    <section
      data-slot="divergencias-do-centro"
      aria-labelledby="titulo-das-divergencias"
      className="flex flex-col gap-3"
    >
      <h2 id="titulo-das-divergencias" className="text-heading">
        {PESSOAL.divergencias}
      </h2>
      <p className="text-meta text-ink-muted">{PESSOAL.divergenciasMeta}</p>
      {semLeituraConfessional || ordenadas.length === 0 ? (
        <p className="text-leitura text-ink-muted [overflow-wrap:anywhere]">{PESSOAL.semLeitura}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {ordenadas.map((leitura, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a ordem fixa das tradições é o índice desta lista
            <div key={`${leitura.tradicao}-${i}`} className="flex flex-col gap-1">
              <h3 className="text-label">{PESSOAL.tradicoes[leitura.tradicao]}</h3>
              <p className="text-leitura [overflow-wrap:anywhere]">{leitura.resumo}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * O estado `pessoal` (ASST-06): o aviso fixo antes da lista, as afirmações com Citação, a contagem das retiradas, as Divergências
 * autoradas na ordem fixa e "A decisão é sua." por último — a decisão nunca é do Assistente.
 */
export function EstadoPessoal({
  resposta,
}: {
  resposta: Extract<Resposta, { estado: "pessoal" }>;
}) {
  return (
    <section
      data-slot="estado-pessoal"
      aria-labelledby="titulo-da-resposta"
      className="flex flex-col gap-4"
    >
      {/* O aviso fixo abre a seção, acima do título: a 390 px ele cai na primeira dobra com folga (achado A5 do 04-35). */}
      <StatusMessage tipo="informacao">{PESSOAL.aviso}</StatusMessage>
      <div className="flex flex-col items-start gap-2">
        <h2 id="titulo-da-resposta" data-foco tabIndex={-1} className="text-heading outline-none">
          {RESPOSTA.titulo}
        </h2>
        {/* O rótulo de IA: contorno tracejado, sem ícone `check`, e a palavra "verificada" não aparece. Sem afirmação
            não há o que rotular: o rótulo some (achado A4 do 04-35, falha fechada do modo pessoal). */}
        {resposta.afirmacoes.length > 0 ? (
          <p
            data-slot="rotulo-de-ia"
            className="text-label w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
          >
            {ROTULO_DE_IA}
          </p>
        ) : null}
      </div>
      <ListaDeAfirmacoes afirmacoes={resposta.afirmacoes} />
      {resposta.descartadas > 0 ? (
        <StatusMessage tipo="informacao">{RESPOSTA.parcial(resposta.descartadas)}</StatusMessage>
      ) : resposta.afirmacoes.length === 0 ? (
        // Nada foi mostrado e nada foi contado como retirado (nenhuma afirmação chegou a ser proposta): a tela diz a verdade, sem rótulo vazio.
        <StatusMessage tipo="informacao">{SEM_FONTE.frase}</StatusMessage>
      ) : null}
      <DivergenciasDoCentro
        divergencias={resposta.divergencias}
        semLeituraConfessional={resposta.semLeituraConfessional}
      />
      <p className="text-meta text-ink-muted">{PESSOAL.decisao}</p>
    </section>
  );
}
