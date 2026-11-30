import Link from "next/link";
import { ChipDeFala } from "@/components/mapa/chip-de-fala";
import { Algarismos } from "@/components/ui/algarismos";
import { dividirTrecho } from "@/modules/caderno/trecho";
import type { VersiculoAchadoNoMapa } from "@/modules/mapa/busca";
import { RESULTADO } from "@/modules/mapa/textos";
import { decompor, LIVROS } from "@/modules/referencias";

// Um versículo achado pela busca do Mapa (UI-SPEC tela 3, MAPA-01, MAPA-02): `li` sem cartão, filete embaixo.
// Linha 1: a referência em Rótulo ("Mt 14:19", com "Versículo " só para leitor de tela) e, quando há fala, o chip.
// Linha 2: o versículo INTEIRO em `text-leitura`, `lang="pt-BR"`, com as palavras achadas em `<mark>` (peso 600 e
// sublinhado de 2 px na rubrica, sem fundo: o realce não depende de cor). O texto vem do banco e é dado não confiável:
// entra só como pedaços de TEXTO React (`dividirTrecho`), nunca como HTML. A linha toda é um link para a Passagem
// (`/passagem/{ref}#v-{n}`): o link é a referência (44 px no mínimo) e o pseudo-elemento estende o clique à linha;
// o chip fica fora do link, sem interação.

type Props = {
  versiculo: VersiculoAchadoNoMapa;
  /** O endereço canônico da Passagem do grupo (`paraEndereco`); `null` quando o intervalo não tem endereço. */
  endereco: string | null;
  /** A Passagem do grupo cruza capítulo: o id do versículo na tela é `v-{capítulo}-{n}`. */
  variosCapitulos: boolean;
  /** Só no agrupamento pelo grego (plano 03-39): as notas em meta sob o texto. Sem isto, nada muda. */
  notasDoGrego?: {
    /** Transliterações dos OUTROS grupos em que o versículo também aparece. */
    tambemEm?: readonly string[];
    /** Um dos versículos que a edição crítica grega não traz. */
    semGregoCritico?: boolean;
    /** O link "Passagem: {título}" para a Passagem do versículo. */
    passagem?: { endereco: string | null; titulo: string };
  };
};

/** "Mt 14:19": a abreviatura da tabela dos livros, o capítulo e o número do versículo. */
export function rotuloCurtoDoVersiculo(chave: number): string {
  try {
    const { livro, capitulo, versiculo } = decompor(chave);
    const abreviatura = LIVROS.find((l) => l.numero === livro)?.abreviacoes[0];
    return abreviatura ? `${abreviatura} ${capitulo}:${versiculo}` : `${capitulo}:${versiculo}`;
  } catch {
    return String(chave);
  }
}

/** O destino da linha: o versículo dentro da Passagem do grupo (mesma regra de id de `PassagemBiblica`). */
export function destinoDoVersiculo(
  chave: number,
  endereco: string | null,
  variosCapitulos: boolean,
): string | null {
  if (endereco === null) return null;
  const numero = chave % 1_000;
  const capitulo = Math.floor((chave % 1_000_000) / 1_000);
  return `/passagem/${endereco}#${variosCapitulos ? `v-${capitulo}-${numero}` : `v-${numero}`}`;
}

export function VersiculoAchado({ versiculo, endereco, variosCapitulos, notasDoGrego }: Props) {
  const partes = dividirTrecho(versiculo.texto);
  const destino = destinoDoVersiculo(versiculo.chave, endereco, variosCapitulos);
  const referencia = (
    <>
      <span className="sr-only">Versículo </span>
      {/* Um só item: o link é `flex`, e sem este `span` o texto "Mt " e os algarismos viram itens separados e o espaço
          do fim do texto some ("Mt17:21"). */}
      <span>
        <Algarismos>{rotuloCurtoDoVersiculo(versiculo.chave)}</Algarismos>
      </span>
    </>
  );
  return (
    <li
      data-slot="versiculo-achado"
      data-fala={versiculo.fala}
      className="relative flex flex-col items-start gap-1 border-b border-rule py-2 transition-colors duration-150 last:border-b-0 hover:bg-paper-soft has-[a:focus-visible]:bg-paper-soft"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {destino ? (
          // O link tem 44 px e o contorno de foco; o pseudo-elemento estende o clique à linha toda.
          <Link
            href={destino}
            className="text-label flex min-h-11 items-center rounded-sm text-ink-muted no-underline after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {referencia}
          </Link>
        ) : (
          <span className="text-label flex min-h-11 items-center text-ink-muted">{referencia}</span>
        )}
        <ChipDeFala estado={versiculo.fala} />
      </div>
      <p
        lang="pt-BR"
        data-slot="texto-do-versiculo"
        className="text-leitura [overflow-wrap:anywhere]"
      >
        {partes.map((p, i) =>
          p.achado ? (
            <mark
              // biome-ignore lint/suspicious/noArrayIndexKey: trechos fixos nesta renderização
              key={i}
              className="bg-transparent font-semibold text-inherit underline decoration-rubric decoration-2 underline-offset-4"
            >
              {p.texto}
            </mark>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: trechos fixos nesta renderização
            <span key={i}>{p.texto}</span>
          ),
        )}
      </p>
      {notasDoGrego ? <NotasDoGrego notas={notasDoGrego} /> : null}
    </li>
  );
}

function NotasDoGrego({ notas }: { notas: NonNullable<Props["notasDoGrego"]> }) {
  const { tambemEm = [], semGregoCritico = false, passagem } = notas;
  if (tambemEm.length === 0 && !semGregoCritico && !passagem) return null;
  return (
    <div
      data-slot="notas-do-grego"
      className="text-meta flex flex-col items-start gap-0.5 text-ink-muted"
    >
      {tambemEm.map((outro, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: duas transliterações podem coincidir; a lista é fixa nesta renderização
        <p key={`${i}-${outro}`}>{RESULTADO.emDoisGrupos(outro)}</p>
      ))}
      {semGregoCritico ? <p>{RESULTADO.semGregoCritico}</p> : null}
      {passagem?.endereco ? (
        // `relative z-10` põe o link acima do pseudo-elemento que estende o clique da linha ao versículo.
        <Link
          href={`/passagem/${passagem.endereco}`}
          className="relative z-10 flex min-h-11 items-center rounded-sm text-ink underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {RESULTADO.passagemDoVersiculo(passagem.titulo)}
        </Link>
      ) : null}
    </div>
  );
}
