"use client";

import { Check, CircleCheck, CircleDashed } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  desligarAssistente,
  ligarAssistente,
  type ResultadoDoInterruptor,
} from "@/modules/assistente/acoes-admin";
import type { CodigoDePendencia } from "@/modules/assistente/admin-estado";
import { enderecoDoSegundoFator } from "@/modules/identidade/retorno-segundo-fator";

// O painel do Admin do Assistente (plano 04-31b; UI-SPEC "Tela 4"; ASST-10, ASST-13; AD-01, AD-02): o estado, as pendências para ligar e o controle.
// Recebe só dado já lido e serializável pelo servidor; nada de pergunta de Estudante passa por aqui. Não importa módulo de servidor por valor
// (as duas ações são referências de RPC; o resto é tipo): nenhum `node:*` alcança o navegador.
//
// Regras de tela:
//   - "Ligar" nunca fica `disabled` por pendência: usa `aria-disabled` (continua focável) com o motivo escrito ao lado, ligado por
//     `aria-describedby`. O servidor recusa mesmo assim (as pendências são recalculadas lá e o portão final é do banco);
//   - "Desligar" fica SEMPRE habilitado (mesmo com pendência e com a leitura do estado falha) e age sem diálogo: é a saída de emergência;
//   - uma ação por vez (trava síncrona por referência): enquanto uma roda as duas ficam `aria-busy` e recusam o clique;
//   - leitura do estado que falha NUNCA vira "Desligado" nem zero: a tela diz que não leu ("Não medido");
//   - o resultado de cada ação vem de um texto fixo do servidor, nunca de texto do banco.

/** O que a página leu do estado (o `EstadoDoPainel` do servidor), só o que o painel mostra. */
export type LeituraDoEstado = {
  ligado: boolean;
  pendencias: CodigoDePendencia[];
  podeLigar: boolean;
  neuronsDoDia: number | null;
  neuronsDoMes: number | null;
  cotaPorEstudante: number;
};

type Props = {
  /** `null` = a leitura do estado falhou (nunca é "desligado"). */
  leitura: LeituraDoEstado | null;
  /** Limite diário de neurons do provedor, quando foi possível ler. */
  limiteDoDia: number | null;
  /** Teto mensal em neurons, quando foi possível ler e é maior que zero. */
  tetoMensal: number | null;
  /** A hora da leitura, em Brasília, já formatada pelo servidor ("14:05"). */
  lidoAs: string;
  /** A hora em que o dia do provedor reinicia, em Brasília, já formatada pelo servidor ("21:00"), ou `null`. */
  reinicioDoDia: string | null;
};

const TEXTOS = {
  estado: "Estado",
  ligado: "Ligado",
  desligado: "Desligado",
  naoMedido: "Não medido",
  usoDoDia: "Uso do dia",
  usoDoMes: "Uso do mês",
  tetoMensal: "Teto mensal",
  porEstudante: "Perguntas por Estudante",
  reinicio: "O dia do provedor reinicia às",
  lidoAs: "Lido às",
  neurons: "neurons",
  porDia: "por dia",
  brasilia: "horário de Brasília",
  avisoDeUso: "Não foi possível ler o uso agora.",
  leituraFalhou:
    "Não foi possível ler o estado do Assistente agora. Isto não quer dizer que ele esteja desligado.",
  tentar: "Tentar de novo",
  paraLigar: "Para ligar",
  pronto: "Pronto",
  falta: "Falta",
  controle: "Controle",
  ligar: "Ligar o Assistente",
  ligando: "Ligando…",
  desligar: "Desligar o Assistente",
  desligando: "Desligando…",
  faltam: (n: number) => (n === 1 ? "Falta 1 item para ligar." : `Faltam ${n} itens para ligar.`),
  semLeitura: "Não é possível ligar sem ler o estado.",
  dialogo: {
    titulo: "Ligar o Assistente para os Estudantes?",
    descricao:
      "Estudantes que aceitarem o aviso poderão fazer perguntas. Você pode desligar a qualquer momento.",
    cancelar: "Cancelar",
    confirmar: "Ligar",
  },
  erroDeConexao: "Sem conexão com o servidor. Confira o estado na página antes de tentar de novo.",
  erroGenerico:
    "Não foi possível concluir agora. Confira o estado na página antes de tentar de novo.",
  confirmarSegundoFator: "Confirmar o segundo fator",
} as const;

// As pendências na ordem de leitura. Os motivos são fixos; nenhum carrega valor de configuração, token nem triplete.
const PENDENCIAS: readonly { codigo: CodigoDePendencia; item: string; motivo: string }[] = [
  {
    codigo: "sem-token",
    item: "Token e conta da Cloudflare no cofre",
    motivo: "Falta o token ou a conta da Cloudflare no cofre.",
  },
  {
    codigo: "sem-motor",
    item: "Motor configurado",
    motivo: "Nenhum motor está configurado.",
  },
  {
    codigo: "provedor-fechado",
    item: "Provedor aberto, com limites",
    motivo: "O provedor está desativado ou sem limites definidos.",
  },
  {
    codigo: "sem-aprovacao",
    item: "Gabarito aprovado para o motor, o modelo e a versão de instruções atuais",
    motivo:
      "Nenhuma execução aprovada do gabarito para o motor, o modelo e a versão de instruções atuais.",
  },
  {
    codigo: "crise-provisoria",
    item: "Texto de crise confirmado pelo dono",
    motivo: "O texto de crise ainda é PROVISÓRIO.",
  },
  {
    codigo: "consentimento-provisorio",
    item: "Consentimento confirmado pelo dono",
    motivo: "O texto do consentimento ainda é PROVISÓRIO.",
  },
  {
    codigo: "sem-cota",
    item: "Cota diária por Estudante definida",
    motivo: "A cota por Estudante é zero.",
  },
  {
    codigo: "sem-credito-mensal",
    item: "Teto mensal definido",
    motivo: "O teto mensal é zero.",
  },
];

const NUMERO = new Intl.NumberFormat("pt-BR");
const formatar = (n: number | null): string => (n === null ? TEXTOS.naoMedido : NUMERO.format(n));

// Uma ação por vez em todo o painel. Variável do módulo, síncrona: dois cliques no mesmo quadro leriam o mesmo estado do React.
let emVoo = false;

type Mensagem =
  | { tipo: "sucesso"; texto: string }
  | { tipo: "erro"; texto: string }
  | { tipo: "aviso"; texto: string; segundoFator: string };

export function PainelDoAdmin({ leitura, limiteDoDia, tetoMensal, lidoAs, reinicioDoDia }: Props) {
  const roteador = useRouter();
  const motivoId = useId();
  const [dialogoAberto, setDialogoAberto] = useState(false);
  const [ocupado, setOcupado] = useState<"ligar" | "desligar" | null>(null);
  const [mensagem, setMensagem] = useState<Mensagem | null>(null);
  const botaoDeLigar = useRef<HTMLButtonElement>(null);
  const aviso = useRef<HTMLDivElement>(null);

  const pendentes =
    leitura === null ? [] : PENDENCIAS.filter((p) => leitura.pendencias.includes(p.codigo));
  const podeLigar = leitura?.podeLigar === true && leitura.pendencias.length === 0;
  const motivoDeNaoLigar =
    leitura === null
      ? TEXTOS.semLeitura
      : podeLigar
        ? null
        : TEXTOS.faltam(Math.max(leitura.pendencias.length, 1));
  const porcentagem =
    leitura !== null && leitura.neuronsDoDia !== null && limiteDoDia !== null && limiteDoDia > 0
      ? Math.min(100, Math.round((leitura.neuronsDoDia / limiteDoDia) * 100))
      : null;

  function concluir(resultado: ResultadoDoInterruptor) {
    if (resultado.ok) {
      setMensagem({ tipo: "sucesso", texto: resultado.mensagem });
      // O estado mostrado vem do servidor: recarrega os dados da rota sem perder a mensagem (o componente continua montado).
      roteador.refresh();
    } else if (resultado.motivo === "segundo-fator") {
      setMensagem({
        tipo: "aviso",
        texto: resultado.mensagem,
        segundoFator: enderecoDoSegundoFator(
          resultado.rotaSegundoFator ?? "/admin/segundo-fator",
          "/admin/assistente",
        ),
      });
    } else {
      setMensagem({ tipo: "erro", texto: resultado.mensagem });
      if (resultado.motivo === "pendencias") roteador.refresh();
    }
    queueMicrotask(() => aviso.current?.focus());
  }

  async function agir(qual: "ligar" | "desligar") {
    if (emVoo) return;
    emVoo = true;
    setOcupado(qual);
    setMensagem(null);
    try {
      concluir(await (qual === "ligar" ? ligarAssistente() : desligarAssistente()));
    } catch {
      // A chamada nem chegou ao servidor: nada do erro é lido (ele pode carregar texto do servidor).
      const semRede = typeof navigator !== "undefined" && !navigator.onLine;
      setMensagem({ tipo: "erro", texto: semRede ? TEXTOS.erroDeConexao : TEXTOS.erroGenerico });
      queueMicrotask(() => aviso.current?.focus());
    } finally {
      emVoo = false;
      setOcupado(null);
    }
  }

  function aoClicarEmLigar() {
    if (ocupado !== null || !podeLigar) return;
    setDialogoAberto(true);
  }

  function aoMudarODialogo(abrir: boolean) {
    if (ocupado === "ligar") return;
    setDialogoAberto(abrir);
    // O foco volta ao botão que abriu o diálogo.
    if (!abrir) queueMicrotask(() => botaoDeLigar.current?.focus());
  }

  async function aoConfirmarLigar() {
    if (ocupado !== null) return;
    await agir("ligar");
    setDialogoAberto(false);
  }

  return (
    <div className="flex flex-col gap-8" data-slot="painel-do-admin">
      <section aria-labelledby="estado-do-painel" className="flex flex-col gap-4">
        <h2 id="estado-do-painel" className="text-label">
          {TEXTOS.estado}
        </h2>
        {leitura === null ? (
          <StatusMessage
            tipo="erro"
            acao={
              <Button asChild variant="secondary">
                <Link href="/admin/assistente" scroll={false}>
                  {TEXTOS.tentar}
                </Link>
              </Button>
            }
          >
            {TEXTOS.leituraFalhou}
          </StatusMessage>
        ) : (
          <>
            <p
              data-slot="estado-do-assistente"
              data-estado={leitura.ligado ? "ligado" : "desligado"}
              className={
                leitura.ligado
                  ? "text-ui inline-flex min-h-11 w-fit items-center gap-2 rounded-sm border border-ink bg-ink px-4 font-semibold text-paper"
                  : "text-ui inline-flex min-h-11 w-fit items-center gap-2 rounded-sm border border-dashed border-ink px-4 font-semibold text-ink"
              }
            >
              {leitura.ligado ? (
                <Check aria-hidden="true" strokeWidth={1.5} className="size-5" />
              ) : null}
              {leitura.ligado ? TEXTOS.ligado : TEXTOS.desligado}
            </p>
            {leitura.neuronsDoDia === null || leitura.neuronsDoMes === null ? (
              <StatusMessage tipo="aviso">{TEXTOS.avisoDeUso}</StatusMessage>
            ) : null}
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-[max-content_1fr]">
              <dt className="text-meta text-ink-muted">{TEXTOS.usoDoDia}</dt>
              <dd className="text-ui flex flex-col gap-2" data-slot="uso-do-dia">
                <span>
                  {limiteDoDia !== null && leitura.neuronsDoDia !== null
                    ? `${formatar(leitura.neuronsDoDia)} de ${formatar(limiteDoDia)} ${TEXTOS.neurons}${porcentagem === null ? "" : ` (${porcentagem}%)`}`
                    : `${formatar(leitura.neuronsDoDia)}${leitura.neuronsDoDia === null ? "" : ` ${TEXTOS.neurons}`}`}
                </span>
                {porcentagem !== null ? (
                  <Progress value={porcentagem} aria-label="Uso do dia do provedor" />
                ) : null}
              </dd>
              <dt className="text-meta text-ink-muted">{TEXTOS.usoDoMes}</dt>
              <dd className="text-ui" data-slot="uso-do-mes">
                {leitura.neuronsDoMes === null
                  ? TEXTOS.naoMedido
                  : `${formatar(leitura.neuronsDoMes)} ${TEXTOS.neurons}`}
              </dd>
              {tetoMensal !== null ? (
                <>
                  <dt className="text-meta text-ink-muted">{TEXTOS.tetoMensal}</dt>
                  <dd className="text-ui">{`${formatar(tetoMensal)} ${TEXTOS.neurons}`}</dd>
                </>
              ) : null}
              <dt className="text-meta text-ink-muted">{TEXTOS.porEstudante}</dt>
              <dd className="text-ui">{`${formatar(leitura.cotaPorEstudante)} ${TEXTOS.porDia}`}</dd>
            </dl>
            <p className="text-meta text-ink-muted">
              {reinicioDoDia !== null
                ? `${TEXTOS.reinicio} ${reinicioDoDia} (${TEXTOS.brasilia}). `
                : ""}
              {`${TEXTOS.lidoAs} ${lidoAs} (${TEXTOS.brasilia}).`}
            </p>
          </>
        )}
      </section>

      {leitura !== null ? (
        <section aria-labelledby="pendencias-do-painel" className="flex flex-col gap-4">
          <h2 id="pendencias-do-painel" className="text-label">
            {TEXTOS.paraLigar}
          </h2>
          <ul className="flex flex-col border-y border-rule" data-slot="pendencias-para-ligar">
            {PENDENCIAS.map((p) => {
              const falta = pendentes.includes(p);
              return (
                <li
                  key={p.codigo}
                  data-codigo={p.codigo}
                  data-situacao={falta ? "falta" : "pronto"}
                  className="flex min-h-14 items-start gap-3 border-b border-rule py-3 last:border-b-0"
                >
                  {falta ? (
                    <CircleDashed
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="mt-1 size-5 shrink-0"
                    />
                  ) : (
                    <CircleCheck
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="mt-1 size-5 shrink-0"
                    />
                  )}
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="text-ui [overflow-wrap:anywhere]">
                      <span className="text-label mr-2">
                        {falta ? TEXTOS.falta : TEXTOS.pronto}
                      </span>
                      {p.item}
                    </p>
                    {falta ? (
                      <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                        {p.motivo}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="controle-do-painel" className="flex flex-col gap-4">
        <h2 id="controle-do-painel" className="text-label">
          {TEXTOS.controle}
        </h2>
        <div ref={aviso} tabIndex={-1} className="outline-none" data-slot="resultado-do-painel">
          {mensagem === null ? null : mensagem.tipo === "aviso" ? (
            <StatusMessage
              tipo="aviso"
              acao={
                <Button asChild variant="secondary">
                  <Link href={mensagem.segundoFator}>{TEXTOS.confirmarSegundoFator}</Link>
                </Button>
              }
            >
              {mensagem.texto}
            </StatusMessage>
          ) : (
            <StatusMessage tipo={mensagem.tipo}>{mensagem.texto}</StatusMessage>
          )}
        </div>
        {motivoDeNaoLigar !== null ? (
          <p id={motivoId} className="text-meta text-ink-muted" data-slot="motivo-de-nao-ligar">
            {motivoDeNaoLigar}
          </p>
        ) : null}
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button
            ref={botaoDeLigar}
            type="button"
            variant="primary"
            className="w-full sm:w-auto"
            data-slot="ligar-assistente"
            aria-disabled={!podeLigar || ocupado !== null || undefined}
            aria-describedby={motivoDeNaoLigar !== null ? motivoId : undefined}
            aria-busy={ocupado !== null || undefined}
            onClick={aoClicarEmLigar}
          >
            {ocupado === "ligar" ? TEXTOS.ligando : TEXTOS.ligar}
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="w-full sm:w-auto"
            data-slot="desligar-assistente"
            aria-disabled={ocupado !== null || undefined}
            aria-busy={ocupado !== null || undefined}
            onClick={() => void agir("desligar")}
          >
            {ocupado === "desligar" ? TEXTOS.desligando : TEXTOS.desligar}
          </Button>
        </div>
      </section>

      <AlertDialog open={dialogoAberto} onOpenChange={aoMudarODialogo}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{TEXTOS.dialogo.titulo}</AlertDialogTitle>
            <AlertDialogDescription>{TEXTOS.dialogo.descricao}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* Cancelar vem primeiro no DOM: o foco inicial e a ordem de Tab. */}
          <AlertDialogFooter className="flex-col sm:flex-row">
            <AlertDialogCancel disabled={ocupado === "ligar"}>
              {TEXTOS.dialogo.cancelar}
            </AlertDialogCancel>
            <Button
              type="button"
              variant="primary"
              onClick={() => void aoConfirmarLigar()}
              pendente={ocupado === "ligar"}
              rotuloPendente={TEXTOS.ligando}
            >
              {TEXTOS.dialogo.confirmar}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
