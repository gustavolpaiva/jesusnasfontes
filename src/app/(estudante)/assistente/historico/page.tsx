import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { ApagarHistorico } from "@/components/assistente/apagar-historico";
import { ListaDoHistorico } from "@/components/assistente/lista-do-historico";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import {
  DIAS_DE_RETENCAO,
  ErroDoHistorico,
  lerHistorico,
  type PaginaDoHistorico as PaginaLida,
} from "@/modules/assistente/historico";
import { exigirSessao } from "@/modules/identidade/sessao";

// Título fixo: a pergunta nunca entra no título da aba nem na URL (PRIV-04).
export const metadata = { title: "Histórico" };

// O histórico do Estudante (plano 04-27; UI-SPEC "Tela 3"; ASST-14; T-04-61, T-04-77). Lê SÓ pela sessão (o id vem de `exigirSessao`, nunca da
// URL) e só os últimos 90 dias (o filtro é do SQL em `lerHistorico`). O único parâmetro da URL é o cursor da página seguinte (`ate`: data e id
// da última linha, nunca texto de pergunta); não há busca por texto. Depende da sessão e do banco: nunca gerada no build.
export const dynamic = "force-dynamic";

const POR_PAGINA = 20;

const TEXTOS = {
  eyebrow: "Assistente",
  titulo: "Histórico",
  voltar: "Voltar ao Assistente",
  lede: "Suas perguntas e respostas ficam guardadas por 90 dias. Depois disso são apagadas. O Admin pode ler este histórico.",
  dados: "Baixar meus dados",
  vazio: {
    titulo: "Nenhuma pergunta guardada",
    descricao: "Suas perguntas aparecem aqui por 90 dias.",
    acao: "Fazer uma pergunta",
  },
  semMais: "Não há mais perguntas guardadas depois desta.",
  semPerguntaNestaPagina: "Não há pergunta a mostrar nesta página.",
  maisRecentes: "Voltar às mais recentes",
  mostrarMais: "Mostrar mais",
  erro: "Não conseguimos abrir o seu histórico agora. Isto não quer dizer que ele esteja vazio.",
  tentar: "Tentar de novo",
} as const;

type Parametros = Promise<Record<string, string | string[] | undefined>>;

/** Lê uma página. Cursor que não é o desta tela (adulterado) volta às mais recentes; falha de banco é erro, nunca "vazio". */
async function ler(estudanteId: string, ate: string | undefined): Promise<PaginaLida | "erro"> {
  try {
    return await lerHistorico(estudanteId, { limite: POR_PAGINA, antes: ate });
  } catch (erro) {
    if (erro instanceof ErroDoHistorico && erro.motivo === "cursor") {
      return ler(estudanteId, undefined);
    }
    registrarErro("assistente-historico-leitura", erro);
    return "erro";
  }
}

export default async function PaginaDoHistorico({ searchParams }: { searchParams: Parametros }) {
  const { usuario } = await exigirSessao();
  const consulta = await searchParams;
  const bruto = consulta.ate;
  const ate = typeof bruto === "string" && bruto !== "" ? bruto : undefined;
  const pagina = await ler(usuario.id, ate);
  const itens = pagina === "erro" ? [] : pagina.itens;

  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button asChild variant="ghost" className="-ml-4">
          <Link href="/assistente">
            <ArrowLeft aria-hidden="true" strokeWidth={1.5} />
            {TEXTOS.voltar}
          </Link>
        </Button>
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 className="text-display">{TEXTOS.titulo}</h1>
        <p className="text-leitura">{TEXTOS.lede}</p>
        <Button asChild variant="ghost" className="-ml-4">
          <Link href="/conta">{TEXTOS.dados}</Link>
        </Button>
      </header>

      {pagina === "erro" ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link
                href={
                  ate
                    ? `/assistente/historico?ate=${encodeURIComponent(ate)}`
                    : "/assistente/historico"
                }
              >
                {TEXTOS.tentar}
              </Link>
            </Button>
          }
        >
          {TEXTOS.erro}
        </StatusMessage>
      ) : itens.length === 0 && !pagina.proximo ? (
        // Sem itens E sem página seguinte: o vazio de verdade (sem cursor na URL) ou o fim da paginação (com cursor).
        <div className="flex flex-col gap-4">
          {ate ? <p className="text-leitura text-ink-muted">{TEXTOS.semMais}</p> : null}
          {ate ? (
            <Button asChild variant="secondary" className="self-start">
              <Link href="/assistente/historico" scroll={false}>
                {TEXTOS.maisRecentes}
              </Link>
            </Button>
          ) : (
            <EmptyState
              titulo={TEXTOS.vazio.titulo}
              descricao={TEXTOS.vazio.descricao}
              acao={
                <Button asChild variant="secondary">
                  <Link href="/assistente">{TEXTOS.vazio.acao}</Link>
                </Button>
              }
            />
          )}
        </div>
      ) : (
        // Há itens OU há página seguinte. A leitura descarta a linha cuja resposta não cumpre mais o
        // contrato, mas o cursor da seguinte continua existindo: uma página pode vir SEM itens exibíveis
        // e ainda não ser o fim — a navegação aparece sempre que `proximo` existir, senão o resto da
        // lista ficaria inacessível. A página sem item exibível mostra o texto e o caminho para continuar.
        <div className="flex flex-col gap-6">
          {itens.length > 0 ? (
            <ListaDoHistorico itens={itens} diasDeRetencao={DIAS_DE_RETENCAO} />
          ) : (
            <p className="text-leitura text-ink-muted">{TEXTOS.semPerguntaNestaPagina}</p>
          )}
          <nav
            aria-label="Páginas do histórico"
            className="flex flex-col items-start gap-2 sm:flex-row"
          >
            {pagina.proximo ? (
              <Button asChild variant="secondary">
                <Link
                  href={`/assistente/historico?ate=${encodeURIComponent(pagina.proximo)}`}
                  scroll={false}
                >
                  {TEXTOS.mostrarMais}
                </Link>
              </Button>
            ) : null}
            {ate ? (
              <Button asChild variant="ghost">
                <Link href="/assistente/historico" scroll={false}>
                  {TEXTOS.maisRecentes}
                </Link>
              </Button>
            ) : null}
          </nav>
        </div>
      )}

      {/* Sempre montado: a mensagem de "apagado" sobrevive ao recarregamento que esvazia a lista. O botão só aparece com itens. */}
      <ApagarHistorico temItens={itens.length > 0} />
    </div>
  );
}
