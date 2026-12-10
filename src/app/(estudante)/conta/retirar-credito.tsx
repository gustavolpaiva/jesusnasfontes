"use client";

import { useActionState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { LimiteDeQueda } from "@/components/formulario/limite-de-queda";
import { Button } from "@/components/ui/button";
import {
  type EstadoDaRetirada,
  retirarCreditoDoFormulario,
} from "@/modules/credito-de-fonte/acoes";
import { CREDITO_NA_CONTA } from "@/modules/credito-de-fonte/textos";

// O botão "Retirar o crédito" de uma Proposta. A ação do `<form>` é a PRÓPRIA Server Action (sem fecho de cliente): o envio antes da
// hidratação ou sem JavaScript continua valendo. A falha, do servidor ou de transporte (rede que cai, 503), aparece como mensagem: o nome
// continua publicado até a retirada dar certo, então silêncio aqui seria a pessoa achar que saiu e ele seguir no ar.

const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

function Formulario({ propostaId, caiu }: { propostaId: string; caiu: boolean }) {
  const inicial: EstadoDaRetirada = caiu ? { erro: "falha" } : {};
  const [estado, acao, pendente] = useActionState(retirarCreditoDoFormulario, inicial);
  return (
    <form action={acao} className="flex flex-col gap-2">
      <input type="hidden" name="propostaId" value={propostaId} />
      <div>
        <Button type="submit" variant="secondary" aria-busy={pendente}>
          {CREDITO_NA_CONTA.retirar}
        </Button>
      </div>
      {estado.erro ? (
        <StatusMessage tipo="erro">{semPalavra(CREDITO_NA_CONTA.falha)}</StatusMessage>
      ) : null}
    </form>
  );
}

export function RetirarCredito({ propostaId }: { propostaId: string }) {
  return (
    <LimiteDeQueda>
      {(queda) => <Formulario propostaId={propostaId} caiu={queda !== null} />}
    </LimiteDeQueda>
  );
}
