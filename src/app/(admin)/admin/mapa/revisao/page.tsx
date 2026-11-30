import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { AvisoDaFila } from "@/components/mapa/acoes-da-revisao";
import { enderecoDaFila, FiltrosDaFila } from "@/components/mapa/filtros-da-fila";
import { ItemDaFila } from "@/components/mapa/item-da-fila";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { registrarErro } from "@/lib/registro";
import { exigirAdmin } from "@/modules/identidade/sessao";
import {
  lerEstadoDoFiltro,
  lerLimiteDaFila,
  lerPrecisaoDosTemas,
  lerTipoDoFiltro,
  type PainelDaFila,
  POR_VEZ_DA_FILA,
  type PrecisaoDosTemas,
  painelDaFila,
} from "@/modules/mapa/consultas-revisao";
import { FILA } from "@/modules/mapa/textos";

// A fila de revisão do Mapa (MAPA-09, D-05, D-06; UI-SPEC tela 7), os três verbos são do plano 47 (`AcoesDaRevisao` no item). A fila NÃO é portão
// de publicação: o lede diz isso, e que só os Temas esperam o limiar de precisão (D-15). Só Admin com segundo fator: quem não é Admin
// recebe a mesma 404 de qualquer endereço que não existe (`exigirAdmin`), e o Admin sem segundo fator vai à tela do segundo fator,
// como em toda a administração. A lista, as contagens e o indicador vêm de UMA leitura em instantâneo.
export const dynamic = "force-dynamic";
export const metadata = { title: FILA.titulo };

// A precisão ainda não foi medida (o arquivo é gerado pelo plano 23): sem número, nada é inventado, e os Temas seguem ocultos (D-15).
const PRECISAO_NAO_MEDIDA = "Temas para os Estudantes: ocultos. A precisão ainda não foi medida.";

function textoDaPrecisao(p: PrecisaoDosTemas): string {
  if (!p.medida) return PRECISAO_NAO_MEDIDA;
  return p.aprovado
    ? FILA.precisaoDosTemas.visiveis(p.pontos, p.amostra)
    : FILA.precisaoDosTemas.ocultos(p.pontos);
}

export default async function PaginaDaFila({
  searchParams,
}: {
  searchParams: Promise<{
    estado?: string | string[];
    tipo?: string | string[];
    ate?: string | string[];
  }>;
}) {
  const sessao = await exigirAdmin();
  const bruto = await searchParams;
  const estado = lerEstadoDoFiltro(bruto.estado);
  const tipo = lerTipoDoFiltro(bruto.tipo);
  const ate = lerLimiteDaFila(bruto.ate);

  let painel: PainelDaFila | null = null;
  let precisao: PrecisaoDosTemas | null = null;
  try {
    precisao = lerPrecisaoDosTemas();
    painel = await painelDaFila(sessao.sessao.id, { estado, tipo, ate });
  } catch (erro) {
    unstable_rethrow(erro);
    registrarErro("admin-mapa-fila-de-revisao", erro);
  }

  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-display">{FILA.titulo}</h1>
        <p className="text-leitura">{FILA.lede}</p>
        {painel && precisao ? (
          <div className="flex flex-col gap-1" data-slot="indicador-da-fila">
            <p className="text-meta text-ink-muted" data-slot="indicador-das-ligacoes">
              {[
                FILA.indicador.inferidas(painel.contagens.resumo.inferidas),
                FILA.indicador.revisadas(painel.contagens.resumo.revisadas),
                FILA.indicador.soNaFila(painel.contagens.resumo.soNaFila),
              ].join(" · ")}
            </p>
            <p className="text-meta text-ink-muted" data-slot="precisao-dos-temas">
              {textoDaPrecisao(precisao)}
            </p>
          </div>
        ) : null}
      </div>
      {/* A mensagem de sucesso das ações (plano 47) mora FORA da lista: confirmar a última pendente esvazia a lista na revalidação e
          a confirmação não pode sumir com o item. */}
      <AvisoDaFila />
      {painel === null ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href={enderecoDaFila(estado, tipo, ate)}>Tentar de novo</Link>
            </Button>
          }
        >
          {FILA.erroDeCarga}
        </StatusMessage>
      ) : (
        <>
          <FiltrosDaFila estado={estado} tipo={tipo} contagens={painel.contagens.porEstado} />
          {painel.itens.length === 0 ? (
            estado === "pendentes" && tipo === "todos" ? (
              <EmptyState titulo={FILA.vazio} descricao={FILA.vazioDescricao} />
            ) : (
              <Empty data-slot="fila-sem-resultado">
                <EmptyHeader>
                  <EmptyTitle>{FILA.filtroSemResultado}</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )
          ) : (
            <>
              <h2 className="sr-only">Ligações</h2>
              <Accordion
                type="multiple"
                data-slot="fila-de-ligacoes"
                className="border-t border-border"
              >
                {painel.itens.map((item) => (
                  <ItemDaFila key={item.id} item={item} />
                ))}
              </Accordion>
            </>
          )}
          {painel.restantes > 0 ? (
            <div>
              <Button asChild variant="secondary">
                <Link
                  href={enderecoDaFila(estado, tipo, ate + POR_VEZ_DA_FILA)}
                  scroll={false}
                  data-slot="mais-ligacoes"
                >
                  {FILA.acoes.mostrarMais}
                </Link>
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
