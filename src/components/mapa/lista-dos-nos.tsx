import { LinhaDeLigacao } from "@/components/mapa/linha-de-ligacao";
import { ORDEM_DOS_TIPOS } from "@/modules/mapa/layout-concentrico";
import type { NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { DESENHO } from "@/modules/mapa/textos";

// A lista dos nós do desenho (plano 03-44; MAPA-06, MAPA-07, D-22; 03-UI-SPEC §6, item 10): o nome de cada
// nó MOSTRADO no desenho também em lista acessível — a via de teclado e de leitor de tela, porque o canvas
// fica fora da ordem de Tab. Tem a mesma estrutura da lista de ligações: uma `LinhaDeLigacao` por nó,
// agrupadas por tipo na ordem dos setores do layout e, dentro do setor, pela ordem estável por id; acima
// dela a frase em meta com o número de ligações do desenho. O nome é dado não confiável: só texto.

function ordenarComoOsSetores(nos: readonly NoDaVisao[]): NoDaVisao[] {
  return [...nos].sort((a, b) => {
    const setorA = ORDEM_DOS_TIPOS.indexOf(a.setor);
    const setorB = ORDEM_DOS_TIPOS.indexOf(b.setor);
    if (setorA !== setorB) return setorA - setorB;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function ListaDosNos({
  nos,
  nivelDoTitulo,
}: {
  /** Os nós que o desenho mostra (nem um a mais, nem um a menos). */
  nos: readonly NoDaVisao[];
  /** O nível do título de cada grupo: 2 quando a tela não tem outro `h2` antes, 3 abaixo do `h2` do painel. */
  nivelDoTitulo: 2 | 3;
}) {
  const Titulo = nivelDoTitulo === 2 ? "h2" : "h3";
  const grupos = new Map<string, NoDaVisao[]>();
  for (const no of ordenarComoOsSetores(nos)) {
    const lista = grupos.get(no.grupo) ?? [];
    lista.push(no);
    grupos.set(no.grupo, lista);
  }
  return (
    <div data-slot="lista-dos-nos" className="flex flex-col gap-6">
      <p className="text-meta text-ink-muted">{DESENHO.lista(nos.length)}</p>
      {[...grupos.entries()].map(([grupo, lista]) => (
        <section key={grupo} data-slot="grupo-dos-nos" className="flex flex-col gap-1">
          <Titulo className="text-label [overflow-wrap:anywhere]">
            {grupo} <span className="text-ink-muted">({lista.length})</span>
          </Titulo>
          <ul>
            {lista.map((no) => (
              <LinhaDeLigacao
                key={no.id}
                titulo={no.rotulo}
                href={no.href}
                {...(no.meta ? { meta: no.meta } : {})}
                origem={no.chip}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
