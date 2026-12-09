import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import {
  type ContagemPorFiltro,
  contarRetornosPorFiltro,
  FILTROS,
  type Filtro,
  lerFiltro,
  listarRetornosDoAdmin,
  type PaginaDaFila,
} from "@/modules/retornos/admin-leitura";
import { MENSAGENS_DA_FILA } from "@/modules/retornos/textos";
import { AvisoDeDecisaoDeRetorno, DecidirRetornoDialogo } from "./decidir-dialogo";
import { ListaDeRetornos } from "./lista-de-retornos";

// A fila de Retornos do Admin (RET-04; AD6-03, AD6-35; UI-SPEC Tela 3), a decisão (plano 06-17) entra por `renderAcoes`, só nas pendentes. `listarRetornosDoAdmin`
// confere `exigirAdmin()` antes de qualquer consulta: quem não é Admin recebe a 404 e quem não tem sessão vai à entrada. Falha de leitura
// vira estado de erro, nunca "zero". Nada do texto do Retorno vai a registro: `registrarErro` leva só rótulo e classe do erro.
export const dynamic = "force-dynamic";
export const metadata = { title: "Retornos" };

const BASE = "/admin/retornos";
const LEDE =
  "Aqui você lê o que os Estudantes enviaram e decide se acata ou recusa. Acatar só registra a decisão: não cria tarefa.";
const TENTAR_DE_NOVO = "Tentar de novo";
const MOSTRAR_MAIS = "Mostrar mais";
const ROTULO_DO_FILTRO: Record<Filtro, string> = {
  pendentes: "Pendentes",
  acatados: "Acatados",
  recusados: "Recusados",
};
/** A mensagem do módulo abre com a palavra de rótulo; o `StatusMessage` já a escreve. */
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const hrefDoFiltro = (f: Filtro, cursor?: string) => {
  const q = new URLSearchParams();
  if (f !== "pendentes") q.set("filtro", f);
  if (cursor) q.set("cursor", cursor);
  const s = q.toString();
  return s ? `${BASE}?${s}` : BASE;
};

export default async function PaginaDeRetornos({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string | string[]; cursor?: string | string[] }>;
}) {
  const { filtro: filtroBruto, cursor: cursorBruto } = await searchParams;
  const filtro = lerFiltro(filtroBruto);
  // Cursor que não é texto simples é ignorado (primeira página); a validação de fato é do módulo.
  const cursor = typeof cursorBruto === "string" && cursorBruto.length > 0 ? cursorBruto : null;

  let pagina: PaginaDaFila | null = null;
  let contagem: ContagemPorFiltro | null = null;
  try {
    pagina = await listarRetornosDoAdmin(filtro, cursor);
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-retornos", erro);
  }
  if (pagina !== null) {
    try {
      contagem = await contarRetornosPorFiltro();
    } catch (erro) {
      unstable_rethrow(erro);
      registrarErro("admin-retornos-contagem", erro);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-label text-rubric">Admin</p>
        <h1 className="text-display">Retornos</h1>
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
          {semPalavra(MENSAGENS_DA_FILA.erro)}
        </StatusMessage>
      ) : (
        <>
          <nav aria-label="Filtro dos retornos" data-slot="filtro-retornos">
            <ul className="flex flex-wrap gap-2">
              {FILTROS.map((f) => {
                const ativo = filtro === f;
                // As três contagens vêm do módulo; contagem que falha não aparece (nunca vira "0").
                const n = contagem !== null ? ` (${contagem[f]})` : "";
                return (
                  <li key={f} className="flex">
                    <Link
                      href={hrefDoFiltro(f)}
                      aria-current={ativo ? "true" : undefined}
                      data-slot="filtro-retornos-item"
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
          <AvisoDeDecisaoDeRetorno />
          <ListaDeRetornos
            retornos={pagina.itens}
            filtro={filtro}
            renderAcoes={(r) =>
              r.situacao === "pendente" ? (
                <DecidirRetornoDialogo retornoId={r.id} tipo={r.tipo} alvo={r.alvo} />
              ) : null
            }
          />
          {pagina.proximoCursor ? (
            <div>
              <Button asChild variant="secondary">
                <Link
                  href={hrefDoFiltro(filtro, pagina.proximoCursor)}
                  scroll={false}
                  data-slot="mais-retornos"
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
