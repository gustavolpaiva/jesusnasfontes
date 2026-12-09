import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { listarMeusRetornos, type PaginaDeMeusRetornos } from "@/modules/retornos/meus";
import { MENSAGENS_DOS_MEUS } from "@/modules/retornos/textos";
import { ListaDosMeus } from "./lista-dos-meus";

// "Meus retornos" do Estudante (RET-06; AD6-03; UI-SPEC Tela 2). O id vem SEMPRE da sessão (nunca da URL); a RLS filtra. O único
// parâmetro é o cursor opaco da página seguinte. Falha de leitura vira estado de erro (nunca lista vazia) e `registrarErro` leva só o
// contexto: o texto do Retorno é dado pessoal e nunca vai a log.
export const dynamic = "force-dynamic";
export const metadata = { title: "Meus retornos" };

const BASE = "/retornos";
const ENVIAR = "/retornos/enviar";
const TEXTOS = {
  eyebrow: "Retorno",
  titulo: "Meus retornos",
  lede: "Aqui você vê o que enviou e o que o Admin decidiu.",
  enviar: "Enviar um retorno",
  tentar: "Tentar de novo",
  mostrarMais: "Mostrar mais",
} as const;
/** A mensagem do módulo abre com a palavra de rótulo; o `StatusMessage` já a escreve. */
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

/** Lê uma página. Cursor adulterado (texto fixo do módulo) volta à primeira; qualquer outra falha é erro, nunca "vazio". */
async function ler(
  estudanteId: string,
  cursor: string | null,
): Promise<PaginaDeMeusRetornos | null> {
  try {
    return await listarMeusRetornos(estudanteId, cursor);
  } catch (erro) {
    unstable_rethrow(erro);
    if (cursor !== null && erro instanceof Error && erro.message === "cursor inválido") {
      return ler(estudanteId, null);
    }
    registrarErro("retornos-meus", erro);
    return null;
  }
}

export default async function PaginaMeusRetornos({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { usuario } = await exigirSessao();
  const { cursor: bruto } = await searchParams;
  const cursor = typeof bruto === "string" && bruto.length > 0 ? bruto : null;
  const pagina = await ler(usuario.id, cursor);

  const enviar = (
    <Button asChild variant="secondary">
      <Link href={ENVIAR}>{TEXTOS.enviar}</Link>
    </Button>
  );

  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 className="text-display">{TEXTOS.titulo}</h1>
        <p className="text-meta text-ink-muted">{TEXTOS.lede}</p>
        <Button asChild variant="ghost" className="-ml-4">
          <Link href={ENVIAR}>{TEXTOS.enviar}</Link>
        </Button>
      </header>

      {pagina === null ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href={cursor ? `${BASE}?cursor=${encodeURIComponent(cursor)}` : BASE}>
                {TEXTOS.tentar}
              </Link>
            </Button>
          }
        >
          {semPalavra(MENSAGENS_DOS_MEUS.erro)}
        </StatusMessage>
      ) : pagina.retornos.length === 0 ? (
        <EmptyState
          titulo={MENSAGENS_DOS_MEUS.vazioTitulo}
          descricao={MENSAGENS_DOS_MEUS.vazioDescricao}
          acao={enviar}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <ListaDosMeus retornos={pagina.retornos} />
          {pagina.proximoCursor ? (
            <Button asChild variant="secondary" className="self-start">
              <Link
                href={`${BASE}?cursor=${encodeURIComponent(pagina.proximoCursor)}`}
                scroll={false}
              >
                {TEXTOS.mostrarMais}
              </Link>
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
