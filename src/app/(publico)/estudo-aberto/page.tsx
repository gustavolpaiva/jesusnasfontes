import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Algarismos } from "@/components/ui/algarismos";
import { Convite } from "@/modules/apresentacao/convite";
import { ESTUDO_ABERTO, SLUG_DO_ESTUDO_ABERTO } from "@/modules/apresentacao/textos";
import { OuvirProvider } from "@/modules/audio/contexto";
import { OuvirControl } from "@/modules/audio/ouvir-control";
import { estudoParaFala } from "@/modules/audio/texto-para-fala";
import { dividirEmTrechos } from "@/modules/audio/trechos";
import { CorpoEstudo } from "@/modules/conteudo/corpo-estudo";
import { lerEstudoPorSlug } from "@/modules/conteudo/estudo";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import { estimarVersiculos } from "@/modules/trilhas/estimativa-da-leitura";
import { PassagemCarregando } from "@/modules/trilhas/passagem-biblica";
import { PassagemDoEstudo } from "@/modules/trilhas/passagem-do-estudo";

// O Estudo aberto: UM Estudo fixo (o primeiro da Base histórica), lido sem sessão. O slug é constante, nunca vem do
// endereço: esta rota não abre outro Estudo. O conteúdo é o mesmo que já está no repositório público (CC BY-SA).
// Nada de conta entra aqui: sem posição, sem Anotação, sem concluir, e as Citações saem sem os links para as telas de
// quem entrou (`leituraAberta`). Quem tem conta lê o mesmo Estudo em `/estudos/{slug}`, com tudo isso.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Estudo aberto: O que a história consegue afirmar",
  description:
    "O primeiro Estudo do Jesus nas Fontes, aberto para qualquer pessoa: o que a história consegue afirmar sobre Jesus, com a Fonte de cada afirmação.",
  alternates: { canonical: "/estudo-aberto" },
};

const ID_DO_ESTUDO = "estudo";

export default async function PaginaEstudoAberto() {
  // Slug ausente do banco é a página comum de não encontrado; falha de banco sobe para o `error.tsx`.
  const [estudo, aberto] = await Promise.all([
    lerEstudoPorSlug(SLUG_DO_ESTUDO_ABERTO),
    cadastroAberto(),
  ]);
  if (!estudo) notFound();

  const trechosDoEstudo = dividirEmTrechos(estudoParaFala(estudo, { volta: 1 }));
  const meta = estudo.minutos
    ? `cerca de ${estudo.minutos} ${estudo.minutos === 1 ? "minuto" : "minutos"}`
    : null;

  return (
    <OuvirProvider key={estudo.id}>
      <article className="coluna-leitura flex flex-col gap-8" data-slot="estudo-aberto">
        <header className="flex flex-col gap-3">
          <p className="text-label text-balance text-rubric">
            <Algarismos>{`${ESTUDO_ABERTO.eyebrow} · ${estudo.trilha.nome}`}</Algarismos>
          </p>
          <h1 className="text-display">{estudo.titulo}</h1>
          <p className="text-meta text-ink-muted">{ESTUDO_ABERTO.aviso}</p>
          <OuvirControl
            id="estudo"
            trechos={trechosDoEstudo}
            nome="Ouvir o Estudo"
            rotulo="Ouvir"
            meta="Lendo o Estudo"
            larguraDoBotao="min-w-[9rem]"
          >
            {meta ? <p className="text-meta text-ink-muted">{meta}</p> : null}
          </OuvirControl>
        </header>
        {estudo.passagens.length > 0 ? (
          <Suspense
            fallback={<PassagemCarregando versiculos={estimarVersiculos(estudo.passagens)} />}
          >
            <PassagemDoEstudo estudo={estudo} idDoEstudo={ID_DO_ESTUDO} ligacoes={false} />
          </Suspense>
        ) : null}
        <div id={ID_DO_ESTUDO} tabIndex={-1} className="scroll-mt-6 outline-none">
          <CorpoEstudo estudo={estudo} leituraAberta />
        </div>
        <section
          aria-labelledby="continuar-titulo"
          className="flex flex-col gap-4 border-t border-rule pt-8"
        >
          <h2 id="continuar-titulo" className="text-heading">
            {ESTUDO_ABERTO.continuar.titulo}
          </h2>
          <p className="text-leitura">{ESTUDO_ABERTO.continuar.texto}</p>
          <Convite aberto={aberto} />
        </section>
      </article>
    </OuvirProvider>
  );
}
