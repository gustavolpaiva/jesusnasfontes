import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Algarismos } from "@/components/ui/algarismos";
import { OuvirProvider } from "@/modules/audio/contexto";
import { OuvirControl } from "@/modules/audio/ouvir-control";
import { estudoParaFala } from "@/modules/audio/texto-para-fala";
import { dividirEmTrechos } from "@/modules/audio/trechos";
import { AnotacaoEditor } from "@/modules/caderno/anotacao-editor";
import { lerAnotacaoDoEstudo } from "@/modules/caderno/anotacao-nucleo";
import { CorpoEstudo } from "@/modules/conteudo/corpo-estudo";
import { type EstudoCompleto, lerEstudoPorSlug } from "@/modules/conteudo/estudo";
import { exigirSessao } from "@/modules/identidade/sessao";
import { lerNotasDosIntervalos } from "@/modules/temas/consultas";
import { NotasDaPassagem } from "@/modules/temas/notas-da-passagem";
import { AcoesDoEstudo } from "@/modules/trilhas/acoes-do-estudo";
import { lerEstadoDoEstudo, TRILHA_LEITURA_CONTINUA } from "@/modules/trilhas/consultas";
import { estimarVersiculos } from "@/modules/trilhas/estimativa-da-leitura";
import { eyebrowDoEstudo, vizinhos } from "@/modules/trilhas/navegacao";
import { PassagemCarregando } from "@/modules/trilhas/passagem-biblica";
import { PassagemDoEstudo } from "@/modules/trilhas/passagem-do-estudo";
import { registrarPosicao } from "@/modules/trilhas/posicao";

// A posição muda a cada abertura e a resposta é de uma pessoa só: nunca é guardada em cache
// (também o cabeçalho `Cache-Control: no-store`, em next.config.ts).
export const dynamic = "force-dynamic";

const ID_DO_ESTUDO = "estudo";

function metaDoEstudo(estudo: EstudoCompleto): string {
  const duracao =
    estudo.trilha.id === TRILHA_LEITURA_CONTINUA
      ? "um capítulo, de 4 a 8 minutos"
      : estudo.minutos
        ? `cerca de ${estudo.minutos} ${estudo.minutos === 1 ? "minuto" : "minutos"}`
        : null;
  return [duracao, estudo.passagens.length > 0 ? null : "sem leitura bíblica neste Estudo"]
    .filter(Boolean)
    .join(" · ");
}

async function NotasDoEstudo({ estudo }: { estudo: EstudoCompleto }) {
  const notas = await lerNotasDosIntervalos(estudo.passagens);
  return <NotasDaPassagem notas={notas} />;
}

export default async function PaginaEstudo({ params }: { params: Promise<{ slug: string }> }) {
  const { usuario } = await exigirSessao();
  const { slug } = await params;
  // Slug inexistente é a página comum de não encontrado; falha de banco sobe para o `error.tsx`.
  const estudo = await lerEstudoPorSlug(slug);
  if (!estudo) notFound();

  await registrarPosicao(usuario.id, { trilhaId: estudo.trilha.id, estudoId: estudo.id });

  const [vizinhanca, estado, anotacao] = await Promise.all([
    vizinhos(estudo),
    lerEstadoDoEstudo(usuario.id, { estudoId: estudo.id, trilhaId: estudo.trilha.id }),
    // A Anotação é privada: só esta leitura com RLS a traz, e ela vai direto ao editor (nunca à voz do Ouvir).
    lerAnotacaoDoEstudo(usuario.id, estudo.id),
  ]);
  const eyebrow = eyebrowDoEstudo({
    trilha: estudo.trilha,
    grupo: estudo.grupo,
    inicioDaPassagem: estudo.passagens[0]?.inicio ?? null,
    indice: vizinhanca?.indice ?? estudo.ordem,
    total: vizinhanca?.total ?? estudo.ordem,
    concluido: estado.concluido,
  });
  const meta = metaDoEstudo(estudo);

  // O texto da voz sai do mesmo conteúdo da tela, montado aqui (o navegador não leva a tabela dos livros).
  const trechosDoEstudo = dividirEmTrechos(estudoParaFala(estudo, { volta: estado.volta }));

  return (
    // Um leitor por Estudo: o controle do Estudo e o do texto bíblico se interrompem, e a fala acaba
    // quando a página sai. A chave remonta o leitor na troca de Estudo.
    <OuvirProvider key={estudo.id}>
      <article className="coluna-leitura flex flex-col gap-8">
        <header className="flex flex-col gap-3">
          <p className="text-label text-balance text-rubric">
            <Algarismos>{eyebrow}</Algarismos>
          </p>
          <h1 className="text-display">{estudo.titulo}</h1>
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
            <PassagemDoEstudo estudo={estudo} idDoEstudo={ID_DO_ESTUDO} ligacoes />
          </Suspense>
        ) : null}
        <Suspense fallback={null}>
          <NotasDoEstudo estudo={estudo} />
        </Suspense>
        {/* Destino do link "Ir para o Estudo": recebe o foco ao ser alcançado. */}
        <div id={ID_DO_ESTUDO} tabIndex={-1} className="scroll-mt-6 outline-none">
          <CorpoEstudo estudo={estudo} volta={estado.volta} />
        </div>
        <AnotacaoEditor
          // Troca de Estudo OU de conta remonta o editor: o texto, a base e o rascunho nunca vazam de um Estudo
          // para outro nem de uma conta para outra (a página refeita com a sessão de B não herda o texto de A).
          key={`anotacao-${usuario.id}-${estudo.id}`}
          estudanteId={usuario.id}
          estudoId={estudo.id}
          inicial={anotacao}
        />
        <AcoesDoEstudo
          // Troca de Estudo remonta o componente: o estado local nunca vaza de um Estudo para outro.
          key={estudo.id}
          estudoId={estudo.id}
          anterior={vizinhanca?.anterior ?? null}
          proximo={vizinhanca?.proximo ?? null}
          concluidoInicial={estado.concluido}
        />
      </article>
    </OuvirProvider>
  );
}
