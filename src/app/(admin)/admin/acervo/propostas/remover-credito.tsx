"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { zerarCreditoAction } from "@/modules/credito-de-fonte/acoes-admin";
import { CREDITO_NO_ADMIN } from "@/modules/credito-de-fonte/textos";

// O botão do Admin que remove SÓ o crédito pedido de uma Proposta (nome inadequado), sem recusar a Fonte. Quem decide é o banco: a ação
// reexige o segundo fator. O nome nunca passa por aqui, só o identificador da Proposta. Depois de remover, a página é relida.

const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

export function RemoverCredito({ propostaId }: { propostaId: string }) {
  const roteador = useRouter();
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function remover() {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      const r = await zerarCreditoAction(propostaId);
      if (r.ok) roteador.refresh();
      else setErro(semPalavra(r.mensagem ?? CREDITO_NO_ADMIN.falha));
    } catch {
      setErro(semPalavra(CREDITO_NO_ADMIN.falha));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-busy={ocupado}
        aria-disabled={ocupado || undefined}
        onClick={remover}
        data-slot="remover-credito"
      >
        {CREDITO_NO_ADMIN.remover}
      </Button>
      {erro ? <StatusMessage tipo="erro">{erro}</StatusMessage> : null}
    </>
  );
}
