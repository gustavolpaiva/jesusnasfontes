import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { PainelDoAdmin } from "@/components/assistente/painel-do-admin";
import { PerguntasDoAdmin } from "@/components/assistente/perguntas-do-admin";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import {
  type EstadoDoPainel,
  estadoDoPainel,
  lerComposicaoDoApp,
} from "@/modules/assistente/admin-estado";
import {
  ErroDaLeituraDoAdmin,
  lerPerguntasDoAdmin,
  type PaginaDaLeituraDoAdmin,
} from "@/modules/assistente/admin-leitura";
import { horaDeVoltaEmBrasilia } from "@/modules/assistente/hora";
import { lerConfiguracao, lerProvedor } from "@/modules/assistente/livro-de-cota";
import { exigirAdmin } from "@/modules/identidade/sessao";

// O painel do Admin do Assistente (plano 04-31b; UI-SPEC "Tela 4"; ASST-10, ASST-13, ASST-15; AD-01, AD-02): estado, pendências para ligar, ligar e
// desligar, e a leitura das perguntas dos Estudantes. Só Admin com segundo fator: quem não é Admin recebe a mesma 404 de qualquer endereço que não
// existe (`exigirAdmin`), e o Admin sem segundo fator vai à tela do segundo fator, como em toda a administração.
//
// Nada daqui liga o Assistente: a página só LÊ (GET nunca muda estado); ligar e desligar são Server Actions do painel, por POST.
// Leitura que falha NUNCA vira "desligado", zero nem lista vazia: o painel mostra que não leu. O único parâmetro da URL é o cursor da página das
// perguntas (`ate`: instante e id da última linha, nunca texto de pergunta); não há busca por texto. A pergunta nunca entra no título nem na URL.
export const dynamic = "force-dynamic";
export const metadata = { title: "Painel do Admin" };

const POR_PAGINA = 20;
const ROTA = "/admin/assistente";
const FUSO = "America/Sao_Paulo";
const HORA_DA_LEITURA = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO,
  hour: "2-digit",
  minute: "2-digit",
});

const TEXTOS = {
  eyebrow: "Admin",
  titulo: "Assistente",
  lede: "Aqui você liga e desliga o Assistente para os Estudantes. Ligar exige que tudo na lista esteja pronto. Desligar nunca exige nada e vale na hora.",
  perguntas: "Perguntas e respostas",
  aviso:
    "Estas são perguntas e respostas de Estudantes. É dado pessoal: leia só o que for necessário e não copie para fora do Admin.",
  vazio: {
    titulo: "Nenhuma pergunta ainda",
    descricao: "Quando um Estudante perguntar, as perguntas aparecem aqui.",
  },
  semMais: "Não há mais perguntas depois desta.",
  erro: "Não foi possível ler as perguntas agora. Isto não quer dizer que não haja nenhuma.",
  tentar: "Tentar de novo",
  mostrarMais: "Mostrar mais",
  maisRecentes: "Voltar às mais recentes",
} as const;

type Parametros = Promise<Record<string, string | string[] | undefined>>;

async function lerEstado(): Promise<EstadoDoPainel | null> {
  try {
    return await estadoDoPainel();
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-assistente-estado", erro);
    return null;
  }
}

/** O limite diário do provedor e o teto mensal, só para mostrar. Falha = `null` ("Não medido"), nunca zero. */
async function lerLimites(): Promise<{ limiteDoDia: number | null; tetoMensal: number | null }> {
  try {
    const configuracao = await lerConfiguracao();
    const composicao = lerComposicaoDoApp();
    const provedor = composicao === null ? null : await lerProvedor(composicao.motor);
    return {
      limiteDoDia:
        provedor !== null &&
        Number.isSafeInteger(provedor.limiteUnidadesDia) &&
        provedor.limiteUnidadesDia > 0
          ? provedor.limiteUnidadesDia
          : null,
      tetoMensal:
        Number.isSafeInteger(configuracao.creditoMensalUnidades) &&
        configuracao.creditoMensalUnidades > 0
          ? configuracao.creditoMensalUnidades
          : null,
    };
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-assistente-limites", erro);
    return { limiteDoDia: null, tetoMensal: null };
  }
}

/** Uma página. Cursor adulterado volta às mais recentes; falha de leitura é erro, nunca "vazio". */
async function lerPagina(
  sessaoId: string,
  ate: string | undefined,
): Promise<PaginaDaLeituraDoAdmin | "erro"> {
  try {
    return await lerPerguntasDoAdmin(sessaoId, { limite: POR_PAGINA, antes: ate });
  } catch (erro) {
    if (erro instanceof ErroDaLeituraDoAdmin && erro.motivo === "cursor" && ate !== undefined) {
      return lerPagina(sessaoId, undefined);
    }
    registrarErro("admin-assistente-perguntas", erro);
    return "erro";
  }
}

export default async function PaginaDoAdminDoAssistente({
  searchParams,
}: {
  searchParams: Parametros;
}) {
  const sessao = await exigirAdmin();
  const consulta = await searchParams;
  const bruto = consulta.ate;
  const ate = typeof bruto === "string" && bruto !== "" ? bruto : undefined;

  const [estado, limites, pagina] = await Promise.all([
    lerEstado(),
    lerLimites(),
    lerPagina(sessao.sessao.id, ate),
  ]);
  const agora = new Date();
  const reinicio = horaDeVoltaEmBrasilia(
    new Date(
      Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate() + 1),
    ).toISOString(),
  );
  const enderecoAtual = ate ? `${ROTA}?ate=${encodeURIComponent(ate)}` : ROTA;

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-8">
      <header className="flex flex-col gap-2">
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 className="text-display">{TEXTOS.titulo}</h1>
        <p className="text-leitura">{TEXTOS.lede}</p>
      </header>

      <PainelDoAdmin
        leitura={
          estado === null
            ? null
            : {
                ligado: estado.ligado,
                pendencias: estado.pendencias,
                podeLigar: estado.podeLigar,
                neuronsDoDia: estado.neuronsDoDia,
                neuronsDoMes: estado.neuronsDoMes,
                cotaPorEstudante: estado.cotaPorEstudante,
              }
        }
        limiteDoDia={limites.limiteDoDia}
        tetoMensal={limites.tetoMensal}
        lidoAs={HORA_DA_LEITURA.format(agora)}
        reinicioDoDia={reinicio}
      />

      <section aria-labelledby="perguntas-do-admin" className="flex flex-col gap-4">
        <h2 id="perguntas-do-admin" className="text-label">
          {TEXTOS.perguntas}
        </h2>
        <StatusMessage tipo="aviso">{TEXTOS.aviso}</StatusMessage>
        {pagina === "erro" ? (
          <StatusMessage
            tipo="erro"
            acao={
              <Button asChild variant="secondary">
                <Link href={enderecoAtual}>{TEXTOS.tentar}</Link>
              </Button>
            }
          >
            {TEXTOS.erro}
          </StatusMessage>
        ) : pagina.itens.length === 0 && pagina.proximo === null ? (
          ate ? (
            <div className="flex flex-col gap-4">
              <p className="text-leitura text-ink-muted">{TEXTOS.semMais}</p>
              <Button asChild variant="secondary" className="self-start">
                <Link href={ROTA} scroll={false}>
                  {TEXTOS.maisRecentes}
                </Link>
              </Button>
            </div>
          ) : (
            <EmptyState titulo={TEXTOS.vazio.titulo} descricao={TEXTOS.vazio.descricao} />
          )
        ) : (
          <div className="flex flex-col gap-6">
            {pagina.itens.length > 0 ? <PerguntasDoAdmin itens={pagina.itens} /> : null}
            <nav
              aria-label="Páginas das perguntas"
              className="flex flex-col items-start gap-2 sm:flex-row"
            >
              {pagina.proximo ? (
                <Button asChild variant="secondary">
                  <Link href={`${ROTA}?ate=${encodeURIComponent(pagina.proximo)}`} scroll={false}>
                    {TEXTOS.mostrarMais}
                  </Link>
                </Button>
              ) : null}
              {ate ? (
                <Button asChild variant="ghost">
                  <Link href={ROTA} scroll={false}>
                    {TEXTOS.maisRecentes}
                  </Link>
                </Button>
              ) : null}
            </nav>
          </div>
        )}
      </section>
    </div>
  );
}
