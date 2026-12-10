"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { ligarTarefaAction } from "@/modules/credito-de-fonte/acoes-admin";
import type { OrigemDaFicha } from "@/modules/credito-de-fonte/credito";
import { ORIGEM_NA_FICHA } from "@/modules/credito-de-fonte/textos";

// A origem da ficha para o Admin (migração 0065): liga a tarefa de ficha (de uma Proposta aprovada) a esta ficha, para a página pública
// mostrar quem propôs a Fonte quando a pessoa pediu crédito. O nome pedido é texto de terceiro: só como texto React. Quem decide é o
// banco (`admin.ligar_tarefa_de_ficha` reexige o segundo fator); esta tela só escolhe e envia identificadores.

const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

type Props = { fonteId: string; slug: string; origem: OrigemDaFicha };

export function OrigemBloco({ fonteId, slug, origem }: Props) {
  const roteador = useRouter();
  const [escolhida, setEscolhida] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: "erro" | "aviso"; texto: string } | null>(null);

  async function ligar() {
    if (ocupado || escolhida === "") return;
    setOcupado(true);
    setAviso(null);
    try {
      const r = await ligarTarefaAction(escolhida, fonteId, slug);
      if (r.ok) {
        roteador.refresh();
      } else if (r.motivo === "segundo-fator" && "mensagem" in r) {
        setAviso({ tipo: "erro", texto: semPalavra(r.mensagem) });
      } else if (r.motivo === "ja-ligada") {
        setAviso({ tipo: "aviso", texto: semPalavra(ORIGEM_NA_FICHA.jaLigada) });
      } else {
        setAviso({ tipo: "erro", texto: semPalavra(ORIGEM_NA_FICHA.falha) });
      }
    } catch {
      setAviso({ tipo: "erro", texto: semPalavra(ORIGEM_NA_FICHA.falha) });
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section
      aria-labelledby="ficha-origem"
      data-slot="origem-da-ficha"
      className="flex flex-col gap-3 border-t border-rule pt-6"
    >
      <h2 id="ficha-origem" className="text-label text-ink-muted">
        {ORIGEM_NA_FICHA.titulo}
      </h2>
      {origem.ligada ? (
        <div className="flex flex-col gap-1" data-slot="origem-ligada">
          <p className="text-leitura [overflow-wrap:anywhere]">
            {`${ORIGEM_NA_FICHA.ligada}: ${origem.ligada.titulo}, ${origem.ligada.autor}.`}
          </p>
          <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
            {origem.ligada.creditoNome === null
              ? ORIGEM_NA_FICHA.semNome
              : `${ORIGEM_NA_FICHA.comNome}: ${origem.ligada.creditoNome}`}
          </p>
        </div>
      ) : (
        <>
          <p className="text-meta text-ink-muted">{ORIGEM_NA_FICHA.frase}</p>
          {origem.disponiveis.length === 0 ? (
            <p className="text-ui">{ORIGEM_NA_FICHA.nenhuma}</p>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-label text-ink-muted">{ORIGEM_NA_FICHA.escolha}</span>
                <select
                  className="text-ui min-h-11 w-full rounded-sm border border-rule-strong bg-paper px-3"
                  value={escolhida}
                  disabled={ocupado}
                  onChange={(e) => setEscolhida(e.target.value)}
                  data-slot="tarefa-de-origem"
                >
                  <option value="">—</option>
                  {origem.disponiveis.map((t) => (
                    <option key={t.id} value={t.id}>
                      {`${t.titulo}, ${t.autor}${t.creditoNome === null ? "" : ` (crédito: ${t.creditoNome})`}`}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                variant="secondary"
                aria-busy={ocupado}
                aria-disabled={ocupado || escolhida === "" || undefined}
                onClick={ligar}
                data-slot="ligar-tarefa"
              >
                {ORIGEM_NA_FICHA.ligar}
              </Button>
            </div>
          )}
          {origem.proximoCursor !== null ? (
            <Link
              href={`/admin/acervo/fichas/${slug}?origem=${origem.proximoCursor}`}
              data-slot="mais-tarefas"
              className="text-ui inline-flex min-h-11 items-center self-start underline"
            >
              {ORIGEM_NA_FICHA.maisTarefas}
            </Link>
          ) : null}
        </>
      )}
      {aviso ? <StatusMessage tipo={aviso.tipo}>{aviso.texto}</StatusMessage> : null}
    </section>
  );
}
