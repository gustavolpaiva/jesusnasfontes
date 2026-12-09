import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import {
  type CadastroNaFila,
  contarCadastrosAguardandoComSessao,
  FILTROS,
  type Filtro,
  LIMITE_DA_LISTA,
  lerEmailDoCadastro,
  lerFilaDeCadastros,
  lerFiltro,
} from "@/modules/identidade/cadastro-aberto/moderacao-leitura";
import { exigirAdmin } from "@/modules/identidade/sessao";
import { AvisoDeDecisaoDeCadastro, DecidirCadastroDialogo } from "./decidir-cadastro-dialogo";
import { ListaDeCadastros } from "./lista-de-cadastros";

// A fila de moderação do cadastro aberto (ABRE-05; AD6-17, AD6-27; UI-SPEC Tela 7). `exigirAdmin()` vem ANTES de qualquer leitura: quem não é
// Admin recebe a 404 e quem não tem segundo fator vai verificá-lo. Falha de leitura vira estado de erro, nunca "zero". O e-mail de
// terceiros só sai por `?ver=<id curto de 8 hex>`, de UMA linha, e o valor de `?ver=` nunca é refletido na página.
export const dynamic = "force-dynamic";
export const metadata = { title: "Cadastros" };

const BASE = "/admin/cadastros";
const LEDE =
  "Aqui você decide se uma conta nova pode usar o Jesus nas Fontes. A pessoa já confirmou o e-mail.";
const ERRO = "Não foi possível carregar os cadastros.";
const FILA_CHEIA = "A fila está no limite; novos pedidos não geram e-mail.";
const ROTULO_DO_FILTRO: Record<Filtro, string> = {
  aguardando: "Aguardando",
  aprovadas: "Aprovadas",
  recusadas: "Recusadas",
};
const HEX8 = /^[0-9a-f]{8}$/;

const hrefDe = (filtro: Filtro, ver: string | null) => {
  const q = new URLSearchParams();
  if (filtro !== "aguardando") q.set("filtro", filtro);
  if (ver) q.set("ver", ver);
  const s = q.toString();
  return s ? `${BASE}?${s}` : BASE;
};

export default async function PaginaDeCadastros({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string | string[]; ver?: string | string[] }>;
}) {
  const { filtro: filtroBruto, ver: verBruto } = await searchParams;
  const filtro = lerFiltro(filtroBruto);
  // Só 8 hexadecimais minúsculos valem; qualquer outro valor é ignorado.
  const ver = typeof verBruto === "string" && HEX8.test(verBruto) ? verBruto : null;
  const sessao = await exigirAdmin();
  const sessaoId = sessao.sessao.id;

  let cadastros: CadastroNaFila[] | null = null;
  let aguardando: number | null = null;
  let aberta: { idCurto: string; email: string } | null = null;
  try {
    cadastros = await lerFilaDeCadastros(sessaoId, filtro);
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-cadastros", erro);
  }
  if (cadastros !== null) {
    try {
      aguardando = await contarCadastrosAguardandoComSessao(sessaoId);
    } catch (erro) {
      unstable_rethrow(erro);
      registrarErro("admin-cadastros-contagem", erro);
    }
    const alvo = ver === null ? undefined : cadastros.find((c) => c.idCurto === ver);
    if (alvo) {
      try {
        const email = await lerEmailDoCadastro(sessaoId, alvo.id);
        if (email !== null) aberta = { idCurto: alvo.idCurto, email };
      } catch (erro) {
        unstable_rethrow(erro);
        registrarErro("admin-cadastros-email", erro);
      }
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-label text-rubric">Admin</p>
        <h1 className="text-display">Cadastros</h1>
        <p className="text-leitura">{LEDE}</p>
      </div>
      {cadastros === null ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href={hrefDe(filtro, null)}>Tentar de novo</Link>
            </Button>
          }
        >
          {ERRO}
        </StatusMessage>
      ) : (
        <>
          <nav aria-label="Filtro dos cadastros" data-slot="filtro-cadastros">
            <ul className="flex flex-wrap gap-2">
              {FILTROS.map((f) => {
                const ativo = filtro === f;
                // Só a contagem de aguardando existe no módulo; contagem que falha não aparece (nunca vira "0").
                const n = f === "aguardando" && aguardando !== null ? ` (${aguardando})` : "";
                return (
                  <li key={f} className="flex">
                    <Link
                      href={hrefDe(f, null)}
                      aria-current={ativo ? "true" : undefined}
                      data-slot="filtro-cadastros-item"
                      className={`text-ui inline-flex min-h-11 items-center gap-2 rounded-sm border px-3 py-1 no-underline transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                        ativo
                          ? "border-ink bg-ink text-paper"
                          : "border-rule-strong text-ink hover:bg-paper-soft"
                      }`}
                    >
                      {ROTULO_DO_FILTRO[f]}
                      {n}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          {filtro === "aguardando" && cadastros.length >= LIMITE_DA_LISTA ? (
            <p className="text-meta text-ink-muted" data-slot="fila-cheia">
              {FILA_CHEIA}
            </p>
          ) : null}
          <AvisoDeDecisaoDeCadastro />
          <ListaDeCadastros
            cadastros={cadastros}
            filtro={filtro}
            aberta={aberta}
            hrefDaLinha={(idCurto) => hrefDe(filtro, idCurto)}
            renderAcoes={(c) => <DecidirCadastroDialogo conviteId={c.id} idCurto={c.idCurto} />}
          />
        </>
      )}
    </div>
  );
}
