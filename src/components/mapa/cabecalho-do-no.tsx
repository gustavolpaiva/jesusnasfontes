import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { SeloNivel } from "@/components/acervo/selo-nivel";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import type { Nivel } from "@/modules/acervo/schemas";
import type { EntornoDoNo } from "@/modules/mapa/consultas";
import {
  ROTULO_NOME_EM_PORTUGUES,
  ROTULO_SEM_FORMA_CONSAGRADA,
  rotuloDeNomeOriginal,
} from "@/modules/mapa/rotulos";
import { NO } from "@/modules/mapa/textos";

// O cabeçalho da tela do nó (UI-SPEC tela 5, itens 2 a 4; D-36, D-04, D-25): eyebrow em --rubric
// ("Pessoa", "Lugar", "Tema" ou "Fonte"), `h1` com o nome em português (para Fonte, o título da
// Fonte mais o `SeloNivel`) e, por tipo:
//   - Pessoa e Lugar COM nome em português: a linha de meta com o rótulo D-36 (a mesma gramática
//     tracejada do rótulo da Fase 2) e o nome original (KJV), em `lang="en"` e sem itálico;
//   - Pessoa e Lugar SEM forma consagrada: o nome original fica no título, com a nota em meta;
//   - Tema: o aviso fixo de inferido por IA, sempre presente (StatusMessage de informação);
//   - Fonte: a ação secundária "Abrir a Fonte no Acervo" (44 px, arrow-right).
// Fecha com a contagem em meta ("{n} Passagens ligadas" / "1 Passagem ligada"). Todo texto vem das
// constantes de rotulos.ts e textos.ts; o nome é dado não confiável e entra como texto React.
// O botão "Voltar ao Mapa" NÃO é daqui: fica na rota, como nas demais telas.

/** A linha do nome de Pessoa ou Lugar (D-36): o rótulo tracejado e o nome original, ou a nota. */
function LinhaDoNome({ entorno }: { entorno: EntornoDoNo }) {
  if (entorno.nomeOriginal === null) {
    return <p className="text-meta text-ink-muted">{ROTULO_SEM_FORMA_CONSAGRADA}</p>;
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <span
        data-slot="rotulo-nome-em-portugues"
        className="text-label block w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
      >
        {ROTULO_NOME_EM_PORTUGUES}
      </span>
      <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
        {rotuloDeNomeOriginal("")}
        <span lang="en" className="not-italic">
          {entorno.nomeOriginal}
        </span>
      </p>
    </div>
  );
}

export function CabecalhoDoNo({
  entorno,
  nivelDaFonte,
}: {
  entorno: EntornoDoNo;
  /** O Nível da Fonte (só quando o nó é Fonte); lido pela rota. */
  nivelDaFonte?: Nivel | null;
}) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-label text-rubric">{NO.eyebrows[entorno.tipo]}</p>
      <h1 className="text-display text-balance [overflow-wrap:anywhere]">{entorno.nome}</h1>
      {entorno.tipo === "fonte" && nivelDaFonte ? <SeloNivel nivel={nivelDaFonte} /> : null}
      {entorno.tipo === "pessoa" || entorno.tipo === "lugar" ? (
        <LinhaDoNome entorno={entorno} />
      ) : null}
      {entorno.tipo === "tema" ? (
        <StatusMessage tipo="informacao">{NO.avisoDeTema.replace(/^Aviso\. /, "")}</StatusMessage>
      ) : null}
      {entorno.tipo === "fonte" ? (
        <Button asChild variant="secondary">
          <Link href={`/acervo/${entorno.id}`}>
            {NO.abrirAFonte}
            <ArrowRight aria-hidden="true" strokeWidth={1.5} />
          </Link>
        </Button>
      ) : null}
      <p className="text-meta text-ink-muted">{NO.contagem(entorno.total)}</p>
    </div>
  );
}
