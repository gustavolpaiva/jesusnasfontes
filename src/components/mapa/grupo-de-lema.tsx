import { OrigemDaLigacao } from "@/components/mapa/origem-da-ligacao";
import { VersiculoAchado } from "@/components/mapa/versiculo-achado";
import type { VersiculoAchadoNoMapa } from "@/modules/mapa/busca";
import type {
  GrupoDeLema as GrupoLido,
  VersiculoForaDosGrupos,
  VersiculoNoGrupo,
} from "@/modules/mapa/grupos-por-lema";
import { RESULTADO } from "@/modules/mapa/textos";

// Um grupo do resultado "pelo grego" (UI-SPEC tela 3, MAPA-03, D-11, D-12): `section` com `h2` Título com o lema
// TRANSLITERADO (`lang="grc-Latn"`, `translate="no"`: o tradutor do navegador não o reescreve), em meta a glosa em
// português e a contagem, o chip tracejado de origem (o rótulo de origem inferida com o método `METODOS.grupoGrego`, mais o
// estado "não revisada por pessoa", ambos de `modules/mapa/rotulos.ts` via `OrigemDaLigacao`) e a lista de versículos em ordem canônica, cada um com a nota de "Aparece também no grupo…" quando está
// em dois grupos e o link "Passagem: {título}". Nenhum texto grego chega aqui: o servidor só entrega a transliteração.
// Nome, glosa e texto de versículo são dado não confiável: sempre texto React.

/** Tudo o que a tela precisa para mostrar um versículo achado, resolvido pela chave. */
export type AchadoDoVersiculo = {
  versiculo: VersiculoAchadoNoMapa;
  endereco: string | null;
  variosCapitulos: boolean;
  /** O título da seção de Robertson ou, sem ele, a referência por extenso do grupo de Passagem. */
  tituloDaPassagem: string;
};

type Resolver = (chave: number) => AchadoDoVersiculo | undefined;

export function GrupoDeLema({
  id,
  grupo,
  resolver,
}: {
  id: string;
  grupo: GrupoLido;
  resolver: Resolver;
}) {
  const meta = [grupo.glosaPt, RESULTADO.versiculosDoGrupo(grupo.versiculos.length)]
    .filter((p): p is string => Boolean(p))
    .join(" · ");
  return (
    <section
      id={id}
      aria-labelledby={`${id}-titulo`}
      data-slot="grupo-de-lema"
      className="flex scroll-mt-20 flex-col gap-2"
    >
      <h2 id={`${id}-titulo`} className="text-heading text-balance [overflow-wrap:anywhere]">
        <span lang="grc-Latn" translate="no">
          {grupo.transliteracao}
        </span>
      </h2>
      <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">{meta}</p>
      <OrigemDaLigacao origem="inferida" chave={grupo.origem} estado="nao_revisada" />
      <ol className="flex flex-col">
        {grupo.versiculos.map((v) => (
          <ItemDoGrupo key={v.chave} v={v} resolver={resolver} />
        ))}
      </ol>
    </section>
  );
}

function ItemDoGrupo({ v, resolver }: { v: VersiculoNoGrupo; resolver: Resolver }) {
  const achado = resolver(v.chave);
  if (!achado) return null;
  return (
    <VersiculoAchado
      versiculo={achado.versiculo}
      endereco={achado.endereco}
      variosCapitulos={achado.variosCapitulos}
      notasDoGrego={{
        tambemEm: v.tambemEm,
        passagem: { endereco: achado.endereco, titulo: achado.tituloDaPassagem },
      }}
    />
  );
}

/** O grupo final: versículos que casam a palavra mas não entram em nenhum grupo grego. */
export function GrupoOutrosVersiculos({
  id,
  outros,
  resolver,
}: {
  id: string;
  outros: readonly VersiculoForaDosGrupos[];
  resolver: Resolver;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-titulo`}
      data-slot="grupo-outros-versiculos"
      className="flex scroll-mt-20 flex-col gap-2"
    >
      <h2 id={`${id}-titulo`} className="text-heading text-balance">
        {RESULTADO.outrosVersiculos}
      </h2>
      <p className="text-meta text-ink-muted">{RESULTADO.versiculosDoGrupo(outros.length)}</p>
      <ol className="flex flex-col">
        {outros.map((o) => {
          const achado = resolver(o.chave);
          if (!achado) return null;
          return (
            <VersiculoAchado
              key={o.chave}
              versiculo={achado.versiculo}
              endereco={achado.endereco}
              variosCapitulos={achado.variosCapitulos}
              notasDoGrego={{
                semGregoCritico: o.nota === "sem-grego-critico",
                passagem: { endereco: achado.endereco, titulo: achado.tituloDaPassagem },
              }}
            />
          );
        })}
      </ol>
    </section>
  );
}
