import Link from "next/link";
import { Algarismos } from "@/components/ui/algarismos";
import { ChipPropostaPorIa } from "./nota";
import { COMPARACAO } from "./textos";
import type { LinhaDeComparacao, NotaLida } from "./tipos";

// As duas edições lado a lado (TEMA-04, O1): TODA linha que difere entra; a linha "O que muda" só existe onde há nota
// de variante (é o resumo dela). A grade empilha sozinha: duas colunas só quando cabem 2 x 17 em mais a folga; abaixo
// disso uma coluna, edição crítica primeiro. Nada de tabela nem de rolagem lateral. O texto bíblico entra como texto
// React, byte a byte do que veio do banco.

const GRADE =
  "grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,calc(17*var(--text-leitura))),1fr))]";

function Coluna({ edicao, rotulo, texto }: { edicao: "n4" | "tr"; rotulo: string; texto: string }) {
  return (
    <div data-slot="comparacao-coluna" data-edicao={edicao} className="flex min-w-0 flex-col gap-1">
      <h4 className="text-label text-ink-muted">
        <Algarismos>{rotulo}</Algarismos>
      </h4>
      {texto === "" ? (
        <p className="text-meta text-ink-muted">{COMPARACAO.semVersiculo}</p>
      ) : (
        <p lang="pt-BR" className="text-leitura [overflow-wrap:anywhere]">
          {texto}
        </p>
      )}
    </div>
  );
}

function Linha({ linha, nota }: { linha: LinhaDeComparacao; nota: NotaLida | null }) {
  const iguais = linha.exibida === linha.recebida;
  return (
    <li
      data-slot="comparacao-linha"
      id={`comparacao-${linha.chave}`}
      className="flex scroll-mt-6 flex-col gap-3 border-t border-rule pt-4"
    >
      <h3 className="text-heading">{linha.referencia}</h3>
      <div data-slot="comparacao-colunas" className={GRADE}>
        <Coluna edicao="n4" rotulo={COMPARACAO.colunaCritica} texto={linha.exibida} />
        <Coluna edicao="tr" rotulo={COMPARACAO.colunaRecebida} texto={linha.recebida} />
      </div>
      {nota ? (
        <p data-slot="o-que-muda" className="flex flex-col items-start gap-1">
          <span className="text-label text-ink-muted">O que muda</span>
          <span lang="pt-BR" className="text-leitura [overflow-wrap:anywhere]">
            {nota.resumo}
          </span>
          <ChipPropostaPorIa />
        </p>
      ) : null}
      {iguais && linha.duvidosoNaExibida ? (
        <p className="text-meta text-ink-muted">{COMPARACAO.duvidosoNaCritica}</p>
      ) : null}
      {nota ? (
        <a
          href={`#nota-${nota.id}`}
          className="text-ui inline-flex min-h-11 w-fit items-center underline underline-offset-[3px]"
        >
          {COMPARACAO.verANota}
        </a>
      ) : null}
    </li>
  );
}

export function ComparacaoDeEdicoes({
  linhas,
  notas,
  credito,
}: {
  linhas: readonly LinhaDeComparacao[];
  notas: readonly NotaLida[];
  /** Crédito literal da Bíblia Livre, lido do arquivo de datasets por quem monta a página. */
  credito: string | null;
}) {
  if (linhas.length === 0) return null;
  const porId = new Map(notas.map((n) => [n.id, n]));
  return (
    <section
      aria-labelledby="edicoes-titulo"
      data-slot="comparacao"
      className="flex flex-col gap-4"
    >
      <h2 id="edicoes-titulo" className="text-heading">
        {COMPARACAO.titulo}
      </h2>
      <p className="text-leitura max-w-[calc(25.5*var(--text-leitura))]">{COMPARACAO.frase}</p>
      <p className="text-meta text-ink-muted">{COMPARACAO.sinais}</p>
      <ul className="flex flex-col gap-6">
        {linhas.map((linha) => (
          <Linha
            key={linha.chave}
            linha={linha}
            nota={linha.notaId ? (porId.get(linha.notaId) ?? null) : null}
          />
        ))}
      </ul>
      <div className="flex flex-col gap-1 border-t border-rule pt-4">
        {credito ? <p className="text-meta text-ink-muted">{credito}</p> : null}
        <Link
          href="/creditos"
          className="text-ui inline-flex min-h-11 w-fit items-center underline underline-offset-[3px]"
        >
          {COMPARACAO.creditos}
        </Link>
      </div>
    </section>
  );
}
