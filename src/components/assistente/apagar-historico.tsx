"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { apagarHistoricoDoAssistente } from "@/modules/assistente/acoes-consentimento-historico";

// "Apagar tudo" do histórico (plano 04-27; UI-SPEC "Tela 3"; ASST-14; T-04-75). Botão secundário destrutivo no FIM da lista (nunca no topo, para
// não ser tocado por engano), que abre um `AlertDialog` com o foco inicial em "Cancelar"; Esc fecha e devolve o foco ao botão. A confirmação é
// o botão "Apagar tudo" do diálogo, que chama a Server Action SEM argumento algum (o servidor apaga o histórico de quem está na sessão: não há
// id para forjar). Erro ao apagar fica DENTRO do diálogo, que não fecha e não muda a lista. Depois de apagar: "Feito. Seu histórico foi apagado."
// em `role="status"` e a página se recarrega no vazio. O componente continua montado depois de apagar para a mensagem sobreviver ao recarregamento
// (a lista some e o botão com ela; o foco vai à mensagem). Não há texto de pergunta aqui.

const TEXTOS = {
  gatilho: "Apagar tudo",
  titulo: "Apagar todo o histórico?",
  descricao:
    "Todas as suas perguntas e respostas do Assistente serão apagadas agora. Isso não pode ser desfeito. Apagar o histórico não devolve as perguntas do dia.",
  cancelar: "Cancelar",
  confirmar: "Apagar tudo",
  apagando: "Apagando…",
  feito: "Seu histórico foi apagado.",
  erros: {
    servidor: "Não conseguimos apagar o histórico agora. Nada foi apagado. Tente de novo.",
    conexao: "Sem conexão. Nada foi apagado. Tente de novo quando a conexão voltar.",
  },
} as const;

type Props = {
  /** Há itens na página: sem eles (e antes de apagar) o botão não aparece. */
  temItens: boolean;
};

export function ApagarHistorico({ temItens }: Props) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [pendente, setPendente] = useState(false);
  const [erro, setErro] = useState<keyof typeof TEXTOS.erros | null>(null);
  const [apagado, setApagado] = useState(false);
  const aviso = useRef<HTMLDivElement>(null);

  // Depois de apagar o botão sai da tela com a lista: o foco vai à mensagem.
  useEffect(() => {
    if (apagado) aviso.current?.focus();
  }, [apagado]);

  function aoMudar(valor: boolean) {
    // Enquanto apaga o diálogo não fecha por Esc nem por clique fora.
    if (pendente) return;
    setAberto(valor);
    if (valor) setErro(null);
  }

  async function apagar() {
    if (pendente) return;
    setPendente(true);
    setErro(null);
    try {
      const r = await apagarHistoricoDoAssistente();
      if (r.ok) {
        setApagado(true);
        setAberto(false);
        router.refresh();
      } else {
        setErro("servidor");
      }
    } catch {
      // A chamada nem chegou ao servidor: nada do erro é lido.
      setErro(typeof navigator !== "undefined" && !navigator.onLine ? "conexao" : "servidor");
    }
    setPendente(false);
  }

  return (
    <div data-slot="apagar-historico" className="flex flex-col items-start gap-4">
      {apagado ? (
        <div ref={aviso} tabIndex={-1} className="w-full outline-none">
          <StatusMessage tipo="sucesso">{TEXTOS.feito}</StatusMessage>
        </div>
      ) : null}
      {temItens ? (
        <AlertDialog open={aberto} onOpenChange={aoMudar}>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="destructive">
              <Trash2 aria-hidden="true" strokeWidth={1.5} />
              {TEXTOS.gatilho}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>{TEXTOS.titulo}</AlertDialogTitle>
              <AlertDialogDescription>{TEXTOS.descricao}</AlertDialogDescription>
            </AlertDialogHeader>
            {erro ? <StatusMessage tipo="erro">{TEXTOS.erros[erro]}</StatusMessage> : null}
            {/* Cancelar vem primeiro no DOM: o foco inicial e a ordem de Tab. */}
            <AlertDialogFooter className="flex-col sm:flex-row">
              <AlertDialogCancel disabled={pendente}>{TEXTOS.cancelar}</AlertDialogCancel>
              <Button
                type="button"
                variant="destructiveSolid"
                onClick={apagar}
                pendente={pendente}
                rotuloPendente={TEXTOS.apagando}
              >
                {TEXTOS.confirmar}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}
