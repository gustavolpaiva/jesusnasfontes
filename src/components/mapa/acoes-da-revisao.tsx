"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import type { TemaDoVocabulario } from "@/components/mapa/escolha-de-tema";
import {
  FormularioDeCorrecao,
  type NovoAlvoDaCorrecao,
} from "@/components/mapa/formulario-de-correcao";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { enderecoDoSegundoFator } from "@/modules/identidade/retorno-segundo-fator";
import {
  confirmarLigacaoAction,
  corrigirLigacaoAction,
  type ResultadoDaAcaoDeRevisao,
  removerLigacaoAction,
} from "@/modules/mapa/acoes-revisao";
import {
  type CodigoDoErro,
  classificarFalhaDeChamada,
  codigoDoMotivo,
  mensagemDoErro,
  semPalavraDeAbertura,
} from "@/modules/mapa/erros-da-revisao";
import { FILA } from "@/modules/mapa/textos";

// As três ações do item da fila (plano 03-47; MAPA-09, D-06; UI-SPEC tela 7): "Confirmar ligação" e "Corrigir ligação" secundários,
// "Remover ligação" destrutivo, NENHUM primário por item (o único primário da tela é o "Salvar correção" do formulário aberto).
// Confirmar não tem diálogo (é reversível por correção posterior); remover abre `AlertDialog` com o foco inicial em "Cancelar"
// e a consequência dita; corrigir abre o formulário no próprio item.
//
// As regras de tela que cruzam itens (T-03-66, as lições da lista de Graus):
//   - UMA escrita por vez em TODA a lista: a trava é uma variável do módulo, síncrona (dois cliques no mesmo quadro leriam o mesmo
//     estado). Enquanto ela está tomada, os botões de todos os itens ficam `aria-disabled` (continuam focáveis) e RECUSAM o clique;
//   - o cliente NÃO guarda a lista: depois de cada ato a ação revalida a rota e o servidor manda a lista de novo. O hash que vai
//     na ação é o que o item recebeu do servidor, nunca um que o cliente tenha calculado, e nada é casado por posição, só pelo id;
//   - a mensagem de SUCESSO mora em `AvisoDaFila`, que a página monta fora da lista: confirmar a última pendente esvazia a lista na
//     revalidação, e uma mensagem dentro do item sumiria com ele (achado da revisão do plano 02-21). Ela recebe o foco;
//   - os erros ficam no item (nada mudou, o item continua lá) e NUNCA alteram estado.

// ───────────────────────── a trava e a mensagem de sucesso, do módulo ─────────────────────────

type Estado = { emVoo: boolean; sucesso: { chave: number; texto: string } | null };

const ESTADO_DO_SERVIDOR: Estado = { emVoo: false, sucesso: null };
let estado: Estado = ESTADO_DO_SERVIDOR;
let contador = 0;
const ouvintes = new Set<() => void>();

function mudar(novo: Partial<Estado>) {
  estado = { ...estado, ...novo };
  for (const ouvinte of ouvintes) ouvinte();
}
function assinar(ouvinte: () => void) {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}
const lerEstado = () => estado;
const lerEstadoDoServidor = () => ESTADO_DO_SERVIDOR;

/**
 * Toma a trava de escrita; `false` quando já há outra escrita no ar. Síncrona: a segunda chamada do mesmo quadro já a vê tomada.
 * Exportada só para o teste de unidade provar a exclusão sem navegador.
 */
export function tomarATrava(): boolean {
  if (estado.emVoo) return false;
  // Um ato novo apaga a mensagem do anterior: ela só vale até o próximo.
  mudar({ emVoo: true, sucesso: null });
  return true;
}
/** Devolve a trava (o teste de unidade e o `finally` da escrita). */
export function soltarATrava() {
  if (estado.emVoo) mudar({ emVoo: false });
}
function publicarSucesso(texto: string) {
  contador += 1;
  mudar({ sucesso: { chave: contador, texto } });
}
function limparSucesso() {
  if (estado.sucesso) mudar({ sucesso: null });
}

// ───────────────────────── o aviso de sucesso, fora da lista ─────────────────────────

/**
 * A região de status da fila: a mensagem de sucesso de qualquer item (UI-SPEC: "Feito. …"). A página a monta UMA vez, acima da
 * lista e fora dela, para que sobreviva ao item que sumiu da lista na revalidação, inclusive quando a lista esvazia. A mensagem
 * nova recebe o foco: quem usa leitor de tela é avisado, e quem olha a tela vê onde.
 */
export function AvisoDaFila() {
  const { sucesso } = useSyncExternalStore(assinar, lerEstado, lerEstadoDoServidor);
  const aviso = useRef<HTMLDivElement>(null);
  const chave = sucesso?.chave;

  useEffect(() => {
    if (chave !== undefined) aviso.current?.focus();
  }, [chave]);
  // Quem sai da tela leva a mensagem junto: ela não reaparece na próxima visita.
  useEffect(() => limparSucesso, []);

  return (
    <div
      ref={aviso}
      tabIndex={-1}
      className="outline-none"
      data-slot="aviso-da-fila"
      aria-live="polite"
    >
      {sucesso ? (
        <StatusMessage tipo="sucesso">{semPalavraDeAbertura(sucesso.texto)}</StatusMessage>
      ) : null}
    </div>
  );
}

// ───────────────────────── as três ações ─────────────────────────

type Pedido =
  | { acao: "confirmar" }
  | { acao: "remover" }
  | { acao: "corrigir"; novoAlvo: NovoAlvoDaCorrecao };

type Props = {
  /** O id da Ligação: a única chave (nada é casado por posição). */
  id: string;
  /** O hash que o servidor mandou com o item: é o que o banco confere contra a linha travada. */
  hash: string;
  tipo: "tema" | "paralela";
  /** O vocabulário fechado de Temas; vazio na Ligação de Passagem paralela. */
  vocabulario?: readonly TemaDoVocabulario[];
  /** Ids dos Temas que cada modelo propôs, quando discordaram. */
  propostos?: readonly string[];
  /** O Tema que a Ligação já tem. */
  temaAtual?: string;
};

const VOLTAR_PARA = "/admin/mapa/revisao";
const ROTA_DO_SEGUNDO_FATOR = "/admin/segundo-fator";

function chamar(id: string, hash: string, pedido: Pedido): Promise<ResultadoDaAcaoDeRevisao> {
  if (pedido.acao === "confirmar") return confirmarLigacaoAction({ id, hash });
  if (pedido.acao === "remover") return removerLigacaoAction({ id, hash });
  return corrigirLigacaoAction({ id, hash, novoAlvo: pedido.novoAlvo });
}

export function AcoesDaRevisao({
  id,
  hash,
  tipo,
  vocabulario = [],
  propostos = [],
  temaAtual,
}: Props) {
  const roteador = useRouter();
  const [pendente, iniciar] = useTransition();
  const { emVoo } = useSyncExternalStore(assinar, lerEstado, lerEstadoDoServidor);
  const [formularioAberto, setFormularioAberto] = useState(false);
  const [dialogoAberto, setDialogoAberto] = useState(false);
  const [erro, setErro] = useState<CodigoDoErro | null>(null);
  const [salvando, setSalvando] = useState<Pedido["acao"] | null>(null);
  const ultimoPedido = useRef<Pedido | null>(null);
  const botaoDeCorrigir = useRef<HTMLButtonElement>(null);
  const botaoDeCancelar = useRef<HTMLButtonElement>(null);

  // `emVoo` é a escrita no ar em qualquer item; `pendente` cobre o intervalo até a lista revalidada ser aplicada neste.
  const ocupado = emVoo || pendente;

  async function agir(pedido: Pedido) {
    // A trava é a do módulo (síncrona): `ocupado` do quadro anterior não basta para dois cliques no mesmo quadro.
    if (!tomarATrava()) return;
    ultimoPedido.current = pedido;
    setErro(null);
    setSalvando(pedido.acao);
    const resultado = await new Promise<ResultadoDaAcaoDeRevisao | CodigoDoErro | null>(
      (resolver) => {
        // A transição só termina quando a ação voltou E a lista revalidada foi aplicada.
        iniciar(async () => {
          try {
            resolver(await chamar(id, hash, pedido));
          } catch (falha) {
            const sinal = typeof navigator === "undefined" || navigator.onLine;
            resolver(classificarFalhaDeChamada(falha, sinal));
          } finally {
            soltarATrava();
          }
        });
      },
    );
    setSalvando(null);
    if (resultado === null) return;
    if (typeof resultado === "string") {
      setErro(resultado);
      return;
    }
    if (resultado.ok) {
      publicarSucesso(resultado.mensagem);
      setFormularioAberto(false);
      setDialogoAberto(false);
      return;
    }
    setErro(codigoDoMotivo(resultado.motivo));
  }

  function aoConfirmar() {
    if (ocupado) return;
    void agir({ acao: "confirmar" });
  }

  function aoAlternarCorrecao() {
    if (ocupado) return;
    setErro(null);
    setFormularioAberto((aberto) => !aberto);
  }

  function aoCancelarCorrecao() {
    setFormularioAberto(false);
    // O foco volta ao botão que abriu o formulário.
    queueMicrotask(() => botaoDeCorrigir.current?.focus());
  }

  function aoMudarODialogo(abrir: boolean) {
    // Aberto só quando nada está sendo escrito; fechar vale sempre.
    if (abrir && ocupado) return;
    setDialogoAberto(abrir);
  }

  function recarregar() {
    setErro(null);
    roteador.refresh();
  }

  function repetir() {
    if (ocupado || !ultimoPedido.current) return;
    void agir(ultimoPedido.current);
  }

  const mensagem = erro ? mensagemDoErro(erro) : null;

  return (
    <div className="flex flex-col gap-4" data-slot="acoes-da-revisao">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          data-slot="confirmar-ligacao"
          aria-disabled={ocupado || undefined}
          aria-busy={salvando === "confirmar" || undefined}
          onClick={aoConfirmar}
        >
          {FILA.acoes.confirmar}
        </Button>
        <Button
          ref={botaoDeCorrigir}
          type="button"
          variant="secondary"
          data-slot="corrigir-ligacao"
          aria-disabled={ocupado || undefined}
          aria-expanded={formularioAberto}
          onClick={aoAlternarCorrecao}
        >
          {FILA.acoes.corrigir}
        </Button>
        <AlertDialog open={dialogoAberto} onOpenChange={aoMudarODialogo}>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="destructive"
              data-slot="remover-ligacao"
              aria-disabled={ocupado || undefined}
              aria-busy={salvando === "remover" || undefined}
            >
              {FILA.acoes.remover}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent
            data-slot="dialogo-de-remocao"
            onOpenAutoFocus={(evento) => {
              // O foco inicial é "Cancelar": a ação irreversível nunca é a que o Enter alcança de primeira.
              evento.preventDefault();
              botaoDeCancelar.current?.focus();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{FILA.dialogoDeRemocao.titulo}</AlertDialogTitle>
              <AlertDialogDescription>{FILA.dialogoDeRemocao.corpo}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel ref={botaoDeCancelar} autoFocus>
                {FILA.dialogoDeRemocao.cancelar}
              </AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirmar-remocao"
                onClick={() => void agir({ acao: "remover" })}
              >
                {FILA.dialogoDeRemocao.remover}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      {formularioAberto ? (
        <FormularioDeCorrecao
          tipo={tipo}
          vocabulario={vocabulario}
          propostos={propostos}
          temaAtual={temaAtual}
          ocupado={ocupado}
          salvando={salvando === "corrigir"}
          aoSalvar={(novoAlvo) => void agir({ acao: "corrigir", novoAlvo })}
          aoCancelar={aoCancelarCorrecao}
        />
      ) : null}

      {mensagem ? (
        <div data-slot="erro-da-revisao" data-codigo={erro}>
          <StatusMessage
            tipo={mensagem.tipo}
            acao={
              mensagem.acao ? (
                erro === "segundo_fator" ? (
                  <Button asChild variant="secondary">
                    <a href={enderecoDoSegundoFator(ROTA_DO_SEGUNDO_FATOR, VOLTAR_PARA)}>
                      {mensagem.acao}
                    </a>
                  </Button>
                ) : erro === "mudou" || erro === "revisao_mais_recente" ? (
                  <Button type="button" variant="secondary" onClick={recarregar}>
                    {mensagem.acao}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={ocupado || undefined}
                    onClick={repetir}
                  >
                    {mensagem.acao}
                  </Button>
                )
              ) : undefined
            }
          >
            {mensagem.corpo}
          </StatusMessage>
        </div>
      ) : null}
    </div>
  );
}
