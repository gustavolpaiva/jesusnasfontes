import Link from "next/link";
import { CampoBuscaAcervo } from "@/components/acervo/campo-busca-acervo";
import { ErroDoAcervo } from "@/components/acervo/erro-do-acervo";
import { FiltroNivel } from "@/components/acervo/filtro-nivel";
import { LinhaFonte } from "@/components/acervo/linha-fonte";
import { RotuloRevisadaPorIa } from "@/components/acervo/rotulo-revisada-por-ia";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import { lerCarta } from "@/modules/acervo/carta";
import { type ListaDoAcervo, listarFontesPorNivel } from "@/modules/acervo/consultas-lista";
import {
  contagemEmTexto,
  FRASE_DO_NIVEL,
  lerNivelDoParametro,
  NOME_DO_NIVEL,
} from "@/modules/acervo/niveis";
import { exigirSessao } from "@/modules/identidade/sessao";
import { ENTRADAS } from "@/modules/propostas-de-fonte/textos";

// Lista do Acervo (ACER-01, D-13): as Fontes publicadas, agrupadas por Nível na ordem fixa, com filtro por
// Nível na URL. O parâmetro passa pela lista fechada de Níveis; valor desconhecido ou Nível sem Fonte mostra
// a lista completa e um aviso. Só Fonte publicada e ficha verificada chegam aqui (política de linha).
export const dynamic = "force-dynamic";

const LEDE =
  "As Fontes em que este site se apoia: textos antigos em texto integral e fichas de obras de pesquisa. Cada uma mostra de onde veio e sob qual licença.";

export default async function PaginaDoAcervo({
  searchParams,
}: {
  searchParams: Promise<{ nivel?: string | string[] }>;
}) {
  await exigirSessao();
  const { nivel: bruto } = await searchParams;
  const nivelPedido = lerNivelDoParametro(bruto);
  // Parâmetro presente mas fora da lista fechada: sem filtro, com aviso.
  const parametroInvalido = bruto !== undefined && nivelPedido === null;

  let lista: ListaDoAcervo;
  try {
    lista = await listarFontesPorNivel(nivelPedido);
  } catch (erro) {
    // Só o contexto, o código e a classe vão para o registro: o erro do banco não entra nele.
    registrarErro("acervo-lista", erro);
    return (
      <div className="coluna-leitura flex flex-col gap-6">
        <h1 className="text-display">Acervo</h1>
        <ErroDoAcervo />
      </div>
    );
  }

  if (lista.total === 0) {
    return (
      <div className="coluna-leitura flex flex-col gap-6">
        <h1 className="text-display">Acervo</h1>
        <EmptyState
          titulo="O Acervo ainda está sendo montado"
          descricao="As primeiras Fontes aparecem aqui assim que forem publicadas."
          acao={
            <Button asChild variant="primary">
              <Link href="/trilhas">Ir para as Trilhas</Link>
            </Button>
          }
        />
        <EntradasDeProposta />
      </div>
    );
  }

  const aviso = parametroInvalido || lista.nivelSemFonte;
  // O link da carta só existe quando o dono a publicou E há ficha verificada a que ela se aplica (D-08): nunca leva
  // a uma página vazia.
  const linkDaCarta = lista.haFicha && lerCarta() !== null;

  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <h1 className="text-display">Acervo</h1>
      <p className="text-leitura">{LEDE}</p>
      <CampoBuscaAcervo />
      {aviso ? (
        <StatusMessage tipo="informacao">
          Não há Fontes neste Nível ainda. Mostramos todas.
        </StatusMessage>
      ) : null}
      <FiltroNivel oferecidos={lista.oferecidos} selecionado={lista.nivelAplicado} />
      <p role="status" data-slot="contagem-acervo" className="text-meta text-ink-muted">
        {contagemEmTexto(lista.nivelAplicado, lista.totalMostrado)}
      </p>
      <div className="flex flex-col gap-8">
        {lista.grupos.map((g) => {
          const id = `grupo-${g.nivel}`;
          return (
            <section
              key={g.nivel}
              aria-labelledby={id}
              data-nivel={g.nivel}
              data-slot="grupo-nivel"
            >
              <h2 id={id} className="text-label">
                {NOME_DO_NIVEL[g.nivel]}{" "}
                <span data-slot="contagem-grupo">
                  (<Algarismos>{String(g.fontes.length)}</Algarismos>)
                </span>
              </h2>
              <p className="text-meta mb-2 text-ink-muted">{FRASE_DO_NIVEL[g.nivel]}</p>
              {g.comFichaDeIa ? (
                <div data-slot="aviso-ia-do-grupo" className="mb-2 flex flex-col gap-1">
                  {g.misto ? (
                    <p className="text-meta text-ink-muted">
                      As fichas marcadas “revisada por IA” levam este rótulo:
                    </p>
                  ) : null}
                  <RotuloRevisadaPorIa aviso />
                </div>
              ) : null}
              <ul>
                {g.fontes.map((f) => (
                  <LinhaFonte key={f.slug} fonte={f} marcarIa={g.misto} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {linkDaCarta ? (
        <p data-slot="link-da-carta" className="border-t border-rule pt-4">
          <Link
            href="/acervo/carta-de-neutralidade"
            className="text-ui inline-flex min-h-11 items-center text-rubric underline"
          >
            Por que estas obras? Leia a carta de neutralidade.
          </Link>
        </p>
      ) : null}
      <EntradasDeProposta />
    </div>
  );
}

// Entradas da Fase 5 (plano 05-27; PROP-01, PROP-05; AD5-09): a seção "Falta uma Fonte?" no fim da página,
// nos DOIS estados dela. Link de texto fixo das constantes de ENTRADAS, sem parâmetro do Estudante.
function EntradasDeProposta() {
  return (
    <section
      data-slot="entradas-de-propostas"
      aria-labelledby="acervo-entradas"
      className="border-t border-rule pt-4"
    >
      <h2 id="acervo-entradas" className="text-label mb-2">
        {ENTRADAS.frase}
      </h2>
      <ul className="flex flex-col gap-1">
        <li>
          <Link
            href="/acervo/propor"
            className="text-ui inline-flex min-h-11 items-center underline"
          >
            {ENTRADAS.proporUmaFonte}
          </Link>
        </li>
        <li>
          <Link
            href="/acervo/propostas"
            className="text-ui inline-flex min-h-11 items-center underline"
          >
            {ENTRADAS.minhasPropostas}
          </Link>
        </li>
        {/* Entrada da Fase 6 (plano 06-24; RET-01; AD6-21): o TERCEIRO link da seção, no mesmo molde dos dois
            das Propostas; só este — "Meus retornos" mora na Conta e no pé da tela de envio. */}
        <li>
          <Link
            href="/retornos/enviar"
            className="text-ui inline-flex min-h-11 items-center underline"
          >
            Enviar um retorno
          </Link>
        </li>
      </ul>
    </section>
  );
}
