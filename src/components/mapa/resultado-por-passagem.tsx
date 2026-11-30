import Link from "next/link";
import { VersiculoAchado } from "@/components/mapa/versiculo-achado";
import type { PassagemDaBusca } from "@/modules/mapa/busca";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { decompor, formatarReferencia, LIVROS } from "@/modules/referencias";

// O resultado da busca do Mapa no modo "por Passagem" (UI-SPEC tela 3, MAPA-01): cada grupo é uma `section` com `h2`
// que é um LINK para `/passagem/{ref}` (a referência por extenso e, em meta, o título da seção de Robertson, com a
// marca `ROTULO_TITULO_PROPOSTO_POR_IA` porque a harmonia foi transcrita por IA, D-34), e um `ol` de `VersiculoAchado` em
// ordem canônica. O grupo cobre os versículos ACHADOS: o link abre a Passagem que vai do primeiro ao último achado.
// Título é dado não confiável: sempre texto React. A paginação de 20 grupos e a contagem são da tela que chama.

/** "Mateus 14:13-21": a referência por extenso do intervalo de um grupo (mesma composição de `referenciaDaPassagem`). */
export function referenciaDoGrupo(inicio: number, fim: number): string {
  try {
    const a = decompor(inicio);
    const b = decompor(fim);
    const nome = LIVROS.find((l) => l.numero === a.livro)?.nome;
    if (!nome) return `${inicio}-${fim}`;
    let texto = `${nome} ${a.capitulo}:${a.versiculo}`;
    if (fim !== inicio && b.livro === a.livro) {
      texto += b.capitulo === a.capitulo ? `-${b.versiculo}` : `-${b.capitulo}:${b.versiculo}`;
    }
    return formatarReferencia(texto);
  } catch {
    return `${inicio}-${fim}`;
  }
}

function capituloDe(chave: number): number {
  return Math.floor((chave % 1_000_000) / 1_000);
}

export function ResultadoPorPassagem({ passagens }: { passagens: readonly PassagemDaBusca[] }) {
  return (
    <div data-slot="resultado-por-passagem" className="flex flex-col gap-8">
      {passagens.map((p) => {
        const endereco = paraEndereco(p.inicio, p.fim);
        const referencia = referenciaDoGrupo(p.inicio, p.fim);
        const titulo = p.titulo?.trim() ? p.titulo.trim() : null;
        const cabeca = (
          <>
            <span>{referencia}</span>
            {titulo ? (
              <span className="text-meta block font-normal text-ink-muted">
                {titulo}
                {p.tituloPropostoPorIa ? ` ${ROTULO_TITULO_PROPOSTO_POR_IA}` : null}
              </span>
            ) : null}
          </>
        );
        return (
          <section
            key={`${p.pericopeId ?? "capitulo"}:${p.inicio}`}
            data-slot="resultado-passagem"
            className="flex flex-col gap-2"
          >
            <h2 className="text-heading text-balance [overflow-wrap:anywhere]">
              {endereco ? (
                <Link
                  href={`/passagem/${endereco}`}
                  className="flex min-h-11 flex-col justify-center rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {cabeca}
                </Link>
              ) : (
                <span className="flex min-h-11 flex-col justify-center">{cabeca}</span>
              )}
            </h2>
            <ol className="flex flex-col">
              {p.versiculos.map((v) => (
                <VersiculoAchado
                  key={v.chave}
                  versiculo={v}
                  endereco={endereco}
                  variosCapitulos={capituloDe(p.inicio) !== capituloDe(p.fim)}
                />
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
