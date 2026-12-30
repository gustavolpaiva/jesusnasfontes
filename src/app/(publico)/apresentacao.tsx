import Link from "next/link";
import { SeloNivel } from "@/components/acervo/selo-nivel";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import type { CitacaoDaAfirmacao } from "@/modules/acervo/citacoes-tipos";
import { Convite } from "@/modules/apresentacao/convite";
import { lerEstudoAberto } from "@/modules/apresentacao/estudo-aberto";
import {
  AFIRMACAO_DA_VITRINE,
  COMO_E_FEITO,
  INICIO,
  NIVEIS,
  O_QUE_HA,
  QUEM_FEZ,
  TEMA_NA_APRESENTACAO,
  TRILHAS,
  VITRINE,
} from "@/modules/apresentacao/textos";
import { Afirmacao } from "@/modules/conteudo/afirmacao";
import { CitacaoAfirmacao } from "@/modules/conteudo/citacao-afirmacao";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import { CAMINHO_DO_TEMA } from "@/modules/temas/textos";

// A página inicial de quem ainda não entrou. Fica fora de `page.tsx`, que é chamador cru da sessão (guarda G14: lista
// fechada de imports). Lê do banco só o que já é público: o Estudo aberto, que é o mesmo de `/estudo-aberto` e está no
// repositório sob CC BY-SA, e a chave do cadastro.

type Vitrine = { id: string; texto: string; citacao: CitacaoDaAfirmacao };

/**
 * A Afirmação que a página mostra com a Citação. Vem do banco, do mesmo jeito que o Estudo a mostra: só entra com a
 * aprovação valendo. Sem Citação aprovada, ou com o banco fora, a seção inteira some e o resto da página fica.
 */
async function lerVitrine(): Promise<Vitrine | null> {
  try {
    const estudo = await lerEstudoAberto();
    const comCitacao = estudo?.afirmacoes.filter((a) => a.citacao !== null) ?? [];
    const escolhida = comCitacao.find((a) => a.id === AFIRMACAO_DA_VITRINE) ?? comCitacao[0];
    if (!escolhida?.citacao) return null;
    return { id: escolhida.id, texto: comoFrase(escolhida.texto), citacao: escolhida.citacao };
  } catch (erro) {
    registrarErro("apresentacao-vitrine", erro);
    return null;
  }
}

/** A Afirmação é um trecho de frase do Estudo ("a história pode dizer…"); sozinha na página, vira frase: maiúscula e ponto. */
function comoFrase(texto: string): string {
  const limpo = texto.trim();
  const frase = limpo.charAt(0).toLocaleUpperCase("pt-BR") + limpo.slice(1);
  return /[.!?…]$/.test(frase) ? frase : `${frase}.`;
}

const tituloDeSecao = "text-heading";
const secao = "flex flex-col gap-4 border-t border-rule pt-8";

export async function Apresentacao() {
  const [vitrine, aberto] = await Promise.all([lerVitrine(), cadastroAberto()]);
  return (
    <div className="coluna-leitura flex flex-col gap-10" data-slot="apresentacao">
      <header className="flex flex-col items-start gap-4">
        <p className="text-label text-rubric">{INICIO.eyebrow}</p>
        <h1 className="text-display text-balance">{INICIO.titulo}</h1>
        <p className="text-leitura">{INICIO.lede}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button asChild variant="primary">
            <Link href="/estudo-aberto">{INICIO.lerEstudo}</Link>
          </Button>
          {aberto ? (
            <Button asChild variant="secondary">
              <Link href="/cadastro">{INICIO.criarConta}</Link>
            </Button>
          ) : null}
          <Button asChild variant="ghost">
            <Link href="/entrar">{INICIO.entrar}</Link>
          </Button>
        </div>
        <p className="text-meta text-ink-muted">{INICIO.projeto}</p>
      </header>

      {vitrine ? (
        <section aria-labelledby="vitrine-titulo" className={secao} data-slot="vitrine">
          <h2 id="vitrine-titulo" className={tituloDeSecao}>
            {VITRINE.titulo}
          </h2>
          <p className="text-meta text-ink-muted">{VITRINE.antes}</p>
          <p className="text-leitura border-l-2 border-rubric pl-4">
            <Afirmacao id={vitrine.id}>{vitrine.texto}</Afirmacao>
            <CitacaoAfirmacao
              afirmacaoId={vitrine.id}
              citacao={vitrine.citacao}
              ordinal={null}
              leituraAberta
            />
          </p>
          <p className="text-leitura">{VITRINE.depois}</p>
        </section>
      ) : null}

      <section aria-labelledby="niveis-titulo" className={secao}>
        <h2 id="niveis-titulo" className={tituloDeSecao}>
          {NIVEIS.titulo}
        </h2>
        <ul className="flex flex-col gap-4">
          {NIVEIS.itens.map((item) => (
            <li key={item.nivel} className="flex flex-col items-start gap-2">
              <SeloNivel nivel={item.nivel} />
              <p className="text-leitura">{item.texto}</p>
            </li>
          ))}
        </ul>
        <p className="text-leitura">{NIVEIS.graus}</p>
        <p className="text-leitura">{NIVEIS.divergencias}</p>
      </section>

      <section aria-labelledby="o-que-ha-titulo" className={secao}>
        <h2 id="o-que-ha-titulo" className={tituloDeSecao}>
          {O_QUE_HA.titulo}
        </h2>
        <p className="text-leitura">{O_QUE_HA.trilhas}</p>
        <ol className="flex flex-col divide-y divide-rule border-y border-rule" data-slot="trilhas">
          {TRILHAS.map((trilha, indice) => (
            <li key={trilha.id} className="flex flex-col gap-1 py-4">
              <h3 className="text-ui font-semibold">
                {indice + 1}. {trilha.nome}
              </h3>
              <p className="text-leitura">{trilha.descricao}</p>
            </li>
          ))}
        </ol>
        <p className="text-leitura">{TEMA_NA_APRESENTACAO.texto}</p>
        <Link
          href={CAMINHO_DO_TEMA}
          className="text-ui inline-flex min-h-11 w-fit items-center underline"
        >
          {TEMA_NA_APRESENTACAO.link}
        </Link>
        <dl className="flex flex-col gap-4">
          {O_QUE_HA.itens.map((item) => (
            <div key={item.nome} className="flex flex-col gap-1">
              <dt className="text-ui font-semibold">{item.nome}</dt>
              <dd className="text-leitura">{item.texto}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="como-titulo" className={secao}>
        <h2 id="como-titulo" className={tituloDeSecao}>
          {COMO_E_FEITO.titulo}
        </h2>
        {COMO_E_FEITO.paragrafos.map((p) => (
          <p key={p} className="text-leitura">
            {p}
          </p>
        ))}
        <p className="text-ui flex flex-wrap gap-x-6">
          <Link href="/creditos" className="inline-flex min-h-11 items-center underline">
            {COMO_E_FEITO.creditos}
          </Link>
          <Link href="/privacidade" className="inline-flex min-h-11 items-center underline">
            {COMO_E_FEITO.privacidade}
          </Link>
        </p>
      </section>

      <section aria-labelledby="quem-fez-titulo" className={secao} data-slot="quem-fez">
        <h2 id="quem-fez-titulo" className={tituloDeSecao}>
          {QUEM_FEZ.titulo}
        </h2>
        {QUEM_FEZ.resumo.map((p) => (
          <p key={p} className="text-leitura">
            {p}
          </p>
        ))}
        <p className="text-ui">
          <Link href="/sobre" className="inline-flex min-h-11 items-center underline">
            {QUEM_FEZ.lerMais}
          </Link>
        </p>
      </section>

      <section aria-label="Começar" className={secao}>
        <Convite aberto={aberto} />
      </section>
    </div>
  );
}
