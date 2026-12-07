import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import {
  listarMinhasPropostas,
  type PaginaDeMinhasPropostas,
} from "@/modules/propostas-de-fonte/minhas";
import { ENTRADAS } from "@/modules/propostas-de-fonte/textos";
import { ListaDasMinhas } from "./lista-das-minhas";

// "Minhas propostas" do Estudante (PROP-05; AD5-06, AD5-07; UI-SPEC Tela 2). O id vem SEMPRE da sessão (nunca da URL); a RLS filtra. O único
// parâmetro é o cursor opaco da página seguinte. Falha de leitura vira estado de erro (nunca lista vazia) e `registrarErro` leva só o contexto:
// o texto da Proposta é dado pessoal e nunca vai a log.
export const dynamic = "force-dynamic";
export const metadata = { title: "Minhas propostas" };

const BASE = "/acervo/propostas";
const TEXTOS = {
  eyebrow: "Acervo",
  titulo: "Minhas propostas",
  lede: "Aqui você vê o que propôs e o que o Admin decidiu.",
  vazio: {
    titulo: "Você ainda não propôs nenhuma Fonte",
    descricao: "Se falta uma obra no Acervo, você pode propô-la.",
  },
  erro: "Não foi possível carregar suas propostas.",
  tentar: "Tentar de novo",
  mostrarMais: "Mostrar mais",
} as const;

/** Lê uma página. Cursor adulterado (texto fixo do módulo) volta à primeira; qualquer outra falha é erro, nunca "vazio". */
async function ler(
  estudanteId: string,
  cursor: string | null,
): Promise<PaginaDeMinhasPropostas | null> {
  try {
    return await listarMinhasPropostas(estudanteId, cursor);
  } catch (erro) {
    unstable_rethrow(erro);
    if (cursor !== null && erro instanceof Error && erro.message === "cursor inválido") {
      return ler(estudanteId, null);
    }
    registrarErro("propostas-de-fonte-minhas", erro);
    return null;
  }
}

export default async function PaginaMinhasPropostas({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { usuario } = await exigirSessao();
  const { cursor: bruto } = await searchParams;
  const cursor = typeof bruto === "string" && bruto.length > 0 ? bruto : null;
  const pagina = await ler(usuario.id, cursor);

  const propor = (
    <Button asChild variant="secondary">
      <Link href="/acervo/propor">{ENTRADAS.proporUmaFonte}</Link>
    </Button>
  );

  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 className="text-display">{TEXTOS.titulo}</h1>
        <p className="text-meta text-ink-muted">{TEXTOS.lede}</p>
        <Button asChild variant="ghost" className="-ml-4">
          <Link href="/acervo/propor">{ENTRADAS.proporUmaFonte}</Link>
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
          {TEXTOS.erro}
        </StatusMessage>
      ) : pagina.propostas.length === 0 ? (
        <EmptyState titulo={TEXTOS.vazio.titulo} descricao={TEXTOS.vazio.descricao} acao={propor} />
      ) : (
        <div className="flex flex-col gap-6">
          <ListaDasMinhas propostas={pagina.propostas} />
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
