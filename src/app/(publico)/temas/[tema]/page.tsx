import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Algarismos } from "@/components/ui/algarismos";
import { Convite } from "@/modules/apresentacao/convite";
import { montarCreditos } from "@/modules/creditos/creditos";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import { ComparacaoDeEdicoes } from "@/modules/temas/comparacao-de-edicoes";
import { lerTemaPublico } from "@/modules/temas/consultas";
import { EstudosDoTema } from "@/modules/temas/estudos-do-tema";
import { FontesDoTema } from "@/modules/temas/fontes-do-tema";
import { Glossario } from "@/modules/temas/glossario";
import { Nota } from "@/modules/temas/nota";
import { ehTemaPublico, TEMAS_PUBLICOS } from "@/modules/temas/publicos";
import {
  COMO_LER,
  metaDoTema,
  NOTAS_DO_TEMA,
  PAGINA_DO_TEMA,
  ROTULO_DA_NOTA,
} from "@/modules/temas/textos";

export const dynamic = "force-dynamic";
// Só os Temas da lista pública têm rota: qualquer outro endereço dá 404 antes de a página começar a ser enviada.
export const dynamicParams = false;

export function generateStaticParams(): { tema: string }[] {
  return TEMAS_PUBLICOS.map((tema) => ({ tema }));
}

type Props = { params: Promise<{ tema: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tema } = await params;
  if (!ehTemaPublico(tema)) notFound();
  const lido = await lerTemaPublico(tema);
  if (!lido) notFound();
  return {
    title: lido.nome,
    description: lido.resumo,
    alternates: { canonical: `/temas/${tema}` },
  };
}

export default async function PaginaDoTema({ params }: Props) {
  const { tema } = await params;
  if (!ehTemaPublico(tema)) notFound();
  const [lido, aberto] = await Promise.all([lerTemaPublico(tema), cadastroAberto()]);
  if (!lido) notFound();
  const credito =
    montarCreditos().find((c) => c.nome === "Bíblia Livre (BLIVRE)")?.creditoLiteral ?? null;

  return (
    <article
      data-slot="tema"
      className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-10"
    >
      <header className="flex flex-col gap-3">
        <p className="text-label text-rubric">{PAGINA_DO_TEMA.eyebrow}</p>
        <h1 className="text-display">{lido.nome}</h1>
        <p className="text-leitura max-w-[calc(25.5*var(--text-leitura))]">{lido.resumo}</p>
        <p className="text-meta text-ink-muted">
          <Algarismos>{metaDoTema(lido.estudos.length, lido.notas)}</Algarismos>
        </p>
        {lido.notas.length > 0 ? (
          <p className="text-meta text-ink-muted">{ROTULO_DA_NOTA}</p>
        ) : null}
      </header>
      <EstudosDoTema estudos={lido.estudos} />
      {lido.notas.length > 0 ? (
        <>
          <section
            aria-labelledby="como-ler-titulo"
            data-slot="como-ler"
            className="flex flex-col gap-4"
          >
            <h2 id="como-ler-titulo" className="text-heading">
              {COMO_LER.titulo}
            </h2>
            {COMO_LER.avisos.map((aviso) => (
              <p key={aviso} className="text-leitura max-w-[calc(25.5*var(--text-leitura))]">
                {aviso}
              </p>
            ))}
          </section>
          <section aria-labelledby="notas-titulo" className="flex flex-col gap-4">
            <h2 id="notas-titulo" className="text-heading">
              {NOTAS_DO_TEMA.titulo}
            </h2>
            <ul data-slot="notas-do-tema">
              {lido.notas.map((nota) => (
                <Nota key={nota.id} nota={nota} contexto="tema" />
              ))}
            </ul>
          </section>
          <ComparacaoDeEdicoes linhas={lido.comparacao} notas={lido.notas} credito={credito} />
          <Glossario entradas={lido.glossario} />
          <FontesDoTema fontes={lido.fontes} />
        </>
      ) : null}
      <section aria-label={PAGINA_DO_TEMA.comecar} className="border-t border-rule pt-8">
        <Convite aberto={aberto} />
      </section>
    </article>
  );
}
