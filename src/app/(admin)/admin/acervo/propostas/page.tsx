import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import {
  contarPropostasDeFontePendentesDoAdmin,
  FILTROS,
  type Filtro,
  lerFiltro,
  listarPropostasDoAdmin,
  type PaginaDaFila,
} from "@/modules/propostas-de-fonte/admin-leitura";
import { AvisoDeDecisao, DecidirDialogo } from "./decidir-dialogo";
import { ListaDePropostas } from "./lista-de-propostas";
import { RemoverCredito } from "./remover-credito";

// A fila de Propostas de fonte do Admin (PROP-03; AD5-04, AD5-07; UI-SPEC Tela 3), só leitura. `listarPropostasDoAdmin` confere
// `exigirAdmin()` antes de qualquer consulta: quem não é Admin recebe a 404 e quem não tem sessão vai à entrada. O que falha na leitura
// vira estado de erro, nunca "zero". Nada do texto da Proposta vai a registro: `registrarErro` leva só contexto e classe do erro.
export const dynamic = "force-dynamic";
export const metadata = { title: "Propostas de fonte" };

const BASE = "/admin/acervo/propostas";
const TITULO = "Propostas de fonte";
const LEDE =
  "Aqui você decide se vale escrever a ficha de uma obra proposta. Aprovar não coloca nada no Acervo: cria uma tarefa de ficha em rascunho.";
const ERRO_DE_LEITURA = "Não foi possível carregar as Propostas.";
const TENTAR_DE_NOVO = "Tentar de novo";
const MOSTRAR_MAIS = "Mostrar mais";
const ROTULO_DO_FILTRO: Record<Filtro, string> = {
  pendentes: "Pendentes",
  aprovadas: "Aprovadas",
  recusadas: "Recusadas",
};

const hrefDoFiltro = (f: Filtro, cursor?: string) => {
  const q = new URLSearchParams();
  if (f !== "pendentes") q.set("filtro", f);
  if (cursor) q.set("cursor", cursor);
  const s = q.toString();
  return s ? `${BASE}?${s}` : BASE;
};

export default async function PaginaDePropostas({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string | string[]; cursor?: string | string[] }>;
}) {
  const { filtro: filtroBruto, cursor: cursorBruto } = await searchParams;
  const filtro = lerFiltro(filtroBruto);
  // Cursor que não é um texto simples é ignorado (primeira página); a validação de fato é do módulo.
  const cursor = typeof cursorBruto === "string" && cursorBruto.length > 0 ? cursorBruto : null;

  let pagina: PaginaDaFila | null = null;
  let pendentes: number | null = null;
  try {
    pagina = await listarPropostasDoAdmin(filtro, cursor);
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-propostas-de-fonte", erro);
  }
  if (pagina !== null) {
    try {
      pendentes = await contarPropostasDeFontePendentesDoAdmin();
    } catch (erro) {
      unstable_rethrow(erro);
      registrarErro("admin-propostas-de-fonte-contagem", erro);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-label text-rubric">Admin</p>
        <h1 className="text-display">{TITULO}</h1>
        <p className="text-leitura">{LEDE}</p>
      </div>
      {pagina === null ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href={hrefDoFiltro(filtro, cursor ?? undefined)}>{TENTAR_DE_NOVO}</Link>
            </Button>
          }
        >
          {ERRO_DE_LEITURA}
        </StatusMessage>
      ) : (
        <>
          <nav aria-label="Filtro das propostas" data-slot="filtro-propostas">
            <ul className="flex flex-wrap gap-2">
              {FILTROS.map((f) => {
                const ativo = filtro === f;
                // Só a contagem de pendentes existe no módulo; contagem que falha não aparece (nunca vira "0").
                const n = f === "pendentes" && pendentes !== null ? ` (${pendentes})` : "";
                return (
                  <li key={f} className="flex">
                    <Link
                      href={hrefDoFiltro(f)}
                      aria-current={ativo ? "true" : undefined}
                      data-slot="filtro-propostas-item"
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
          <AvisoDeDecisao />
          <ListaDePropostas
            propostas={pagina.itens}
            filtro={filtro}
            renderCredito={(p) =>
              p.situacao === "recusada" ? null : <RemoverCredito propostaId={p.id} />
            }
            renderAcoes={(p) =>
              p.situacao === "pendente" ? (
                <DecidirDialogo propostaId={p.id} titulo={p.titulo} autor={p.autor} />
              ) : null
            }
          />
          {pagina.proximoCursor ? (
            <div>
              <Button asChild variant="secondary">
                <Link
                  href={hrefDoFiltro(filtro, pagina.proximoCursor)}
                  scroll={false}
                  data-slot="mais-propostas"
                >
                  {MOSTRAR_MAIS}
                </Link>
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
