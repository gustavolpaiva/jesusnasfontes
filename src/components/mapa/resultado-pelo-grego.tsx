import { item as itemDoFiltro, livre as livreDoFiltro } from "@/components/acervo/filtro-nivel";
import { StatusMessage } from "@/components/estado/status-message";
import {
  type AchadoDoVersiculo,
  GrupoDeLema,
  GrupoOutrosVersiculos,
} from "@/components/mapa/grupo-de-lema";
import { referenciaDoGrupo } from "@/components/mapa/resultado-por-passagem";
import type { GregoDaBuscaDoMapa } from "@/modules/mapa/acoes-busca";
import type { PassagemDaBusca } from "@/modules/mapa/busca";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { RESULTADO } from "@/modules/mapa/textos";

// O resultado da busca do Mapa no modo "pelo grego" (UI-SPEC tela 3, MAPA-03, D-11, D-12): o aviso de que a associação
// foi inferida por IA, o `nav` "Ir para o grupo", um grupo por lema transliterado e, no fim, "Outros versículos"
// (sem lema candidato e os 11 ausentes do grego crítico, com a nota). O versículo que contém dois lemas aparece nos
// dois grupos. O servidor devolve só chaves de versículo; o texto, o endereço e o título da Passagem vêm da lista por
// Passagem que a mesma resposta traz. Nenhum caractere grego: só a transliteração (D-11).

const TEXTO_DO_AVISO = (termo: string) => RESULTADO.avisoDoGrego(termo).replace(/^Aviso\.\s*/, "");

/**
 * Junta o agrupamento de uma página seguinte ("Mostrar mais resultados") ao que já está na tela: o mesmo lema soma
 * os versículos, os grupos seguem por contagem decrescente e depois pela transliteração (a regra do servidor), e
 * os versículos e "Outros" ficam em ordem canônica.
 */
export function mesclarGrego(
  atual: GregoDaBuscaDoMapa,
  novo: GregoDaBuscaDoMapa,
): GregoDaBuscaDoMapa {
  // A identidade do grupo é o id opaco do lema: a transliteração pode coincidir entre lemas distintos.
  const porLema = new Map(atual.grupos.map((g) => [g.id, { ...g, versiculos: [...g.versiculos] }]));
  for (const g of novo.grupos) {
    const existente = porLema.get(g.id);
    if (existente) existente.versiculos.push(...g.versiculos);
    else porLema.set(g.id, { ...g, versiculos: [...g.versiculos] });
  }
  const grupos = [...porLema.values()].map((g) => ({
    ...g,
    versiculos: [...g.versiculos].sort((a, b) => a.chave - b.chave),
  }));
  grupos.sort(
    (a, b) =>
      b.versiculos.length - a.versiculos.length ||
      (a.transliteracao < b.transliteracao ? -1 : a.transliteracao > b.transliteracao ? 1 : 0) ||
      (a.id < b.id ? -1 : 1),
  );
  const outros = [...atual.outros, ...novo.outros].sort((a, b) => a.chave - b.chave);
  return { grupos, outros };
}

function capituloDe(chave: number): number {
  return Math.floor((chave % 1_000_000) / 1_000);
}

export function ResultadoPeloGrego({
  termo,
  passagens,
  grego,
}: {
  termo: string;
  passagens: readonly PassagemDaBusca[];
  grego: GregoDaBuscaDoMapa;
}) {
  const achados = new Map<number, AchadoDoVersiculo>();
  for (const p of passagens) {
    const endereco = paraEndereco(p.inicio, p.fim);
    const variosCapitulos = capituloDe(p.inicio) !== capituloDe(p.fim);
    const titulo = p.titulo?.trim()
      ? `${p.titulo.trim()}${p.tituloPropostoPorIa ? ` ${ROTULO_TITULO_PROPOSTO_POR_IA}` : ""}`
      : referenciaDoGrupo(p.inicio, p.fim);
    for (const v of p.versiculos) {
      achados.set(v.chave, { versiculo: v, endereco, variosCapitulos, tituloDaPassagem: titulo });
    }
  }
  const resolver = (chave: number) => achados.get(chave);
  const saltos = [
    ...grego.grupos.map((g, i) => ({
      id: `grupo-lema-${i}`,
      rotulo: g.transliteracao,
      total: g.versiculos.length,
      grego: true,
    })),
    ...(grego.outros.length > 0
      ? [
          {
            id: "grupo-outros",
            rotulo: RESULTADO.outrosVersiculos,
            total: grego.outros.length,
            grego: false,
          },
        ]
      : []),
  ];
  return (
    <div data-slot="resultado-pelo-grego" className="flex flex-col gap-8">
      <StatusMessage tipo="informacao">{TEXTO_DO_AVISO(termo)}</StatusMessage>

      {saltos.length > 0 ? (
        <nav aria-label={RESULTADO.irParaOGrupo} data-slot="ir-para-o-grupo">
          <ul className="flex flex-wrap gap-2">
            {saltos.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className={`${itemDoFiltro} ${livreDoFiltro}`}>
                  <span>
                    {s.grego ? (
                      <span lang="grc-Latn" translate="no">
                        {s.rotulo}
                      </span>
                    ) : (
                      s.rotulo
                    )}
                    <span className="text-meta"> ({s.total})</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {grego.grupos.map((g, i) => (
        <GrupoDeLema key={g.id} id={`grupo-lema-${i}`} grupo={g} resolver={resolver} />
      ))}
      {grego.outros.length > 0 ? (
        <GrupoOutrosVersiculos id="grupo-outros" outros={grego.outros} resolver={resolver} />
      ) : null}
    </div>
  );
}
