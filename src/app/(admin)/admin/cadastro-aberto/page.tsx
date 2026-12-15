import { Lock, LockOpen } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import { type EstadoDaChave, lerEstadoDaChave } from "@/modules/identidade/cadastro-aberto/chave";
import { exigirAdmin } from "@/modules/identidade/sessao";
import { PainelDaChave } from "./painel-da-chave";

// A chave do cadastro aberto (ABRE-01, ABRE-02, ABRE-03; UI-SPEC Tela 6). `exigirAdmin()` vem antes de qualquer leitura: quem não é Admin
// recebe a 404, quem não tem segundo fator vai verificá-lo. O estado vem do banco; leitura que falha vira erro, NUNCA "não" (a chave
// não finge estado). Sem botão que libere o texto jurídico, e sem nome nem e-mail de Admin no histórico.
export const dynamic = "force-dynamic";
export const metadata = { title: "Cadastro aberto" };

const LEDE = "Aqui você vê e muda a chave do cadastro aberto ao público. Ela nasce fechada.";
const ERRO_DE_LEITURA = "Não foi possível ler o estado da chave.";
const VAZIO = "Nenhuma mudança registrada. O cadastro nunca foi aberto.";

const FUSO = "America/Sao_Paulo";
const DIA_E_HORA = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: FUSO,
});

/** O instante vem do banco como texto (`2026-12-07 10:00:00.5+00`): normaliza para ISO e escreve em horário de Brasília. */
function emBrasilia(texto: string | null): string | null {
  if (texto === null) return null;
  const d = new Date(texto.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(DIA_E_HORA.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day} de ${p.month} de ${p.year} às ${p.hour}:${p.minute}`;
}

export default async function PaginaDaChave() {
  const sessao = await exigirAdmin();
  let estado: EstadoDaChave | null = null;
  try {
    estado = await lerEstadoDaChave(sessao.sessao.id);
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-cadastro-aberto", erro);
  }
  const quando = estado ? emBrasilia(estado.alteradoEm) : null;

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-label text-rubric">Admin</p>
        <h1 className="text-display">Cadastro aberto</h1>
        <p className="text-leitura">{LEDE}</p>
      </div>

      {estado === null ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href="/admin/cadastro-aberto">Tentar de novo</Link>
            </Button>
          }
        >
          {ERRO_DE_LEITURA}
        </StatusMessage>
      ) : (
        <>
          <dl className="flex flex-col divide-y divide-rule border-y border-rule">
            <div className="flex flex-col gap-1 py-3" data-slot="estado-da-chave">
              <dt className="text-ui">Cadastro aberto: {estado.aberto ? "sim" : "não"}</dt>
              <dd className="text-meta text-ink-muted">
                {estado.aberto ? "Ligado" : "Desligado"}
                {quando ? ` desde ${quando}` : ". Nunca foi ligado."}
              </dd>
            </div>
            <div className="flex flex-col gap-1 py-3" data-slot="liberacao-juridica">
              <dt className="text-ui">
                Texto jurídico liberado: {estado.textoJuridicoLiberado ? "sim" : "não"}
              </dt>
              <dd className="text-meta text-ink-muted">
                {estado.textoJuridicoLiberado
                  ? "Liberado pelo dono."
                  : "Texto jurídico não liberado. Quem libera é o dono, fora desta tela."}
              </dd>
            </div>
          </dl>

          <PainelDaChave
            aberto={estado.aberto}
            textoJuridicoLiberado={estado.textoJuridicoLiberado}
          />

          <section aria-labelledby="titulo-do-historico" className="flex flex-col gap-3">
            <h2 id="titulo-do-historico" className="text-label text-ink-muted">
              Histórico
            </h2>
            {estado.historico.length === 0 ? (
              <p className="text-leitura" data-slot="historico-vazio">
                {VAZIO}
              </p>
            ) : (
              <ol className="flex flex-col divide-y divide-rule border-y border-rule">
                {estado.historico.map((m) => (
                  <li
                    key={`${m.em}-${m.aberto}`}
                    className="flex flex-col gap-1 py-3"
                    data-slot="mudanca-da-chave"
                  >
                    <p className="text-ui inline-flex items-center gap-2">
                      {m.aberto ? (
                        <LockOpen aria-hidden="true" strokeWidth={1.5} className="size-5" />
                      ) : (
                        <Lock aria-hidden="true" strokeWidth={1.5} className="size-5" />
                      )}
                      {m.aberto ? "Ligado" : "Desligado"}
                    </p>
                    <p className="text-meta text-ink-muted">
                      {emBrasilia(m.em) ?? "Data desconhecida"}
                    </p>
                    {/* Quem mudou, no rótulo anônimo que o banco já devolve ("Admin" ou "conta apagada"); nunca o nome. */}
                    <p className="text-meta text-ink-muted">Por: {m.por}</p>
                    {/* A referência pode ser uma palavra longa sem espaço: quebra dentro da coluna em vez de estourar a largura. */}
                    {m.aberto && m.referencia ? (
                      <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                        Referência: {m.referencia}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  );
}
