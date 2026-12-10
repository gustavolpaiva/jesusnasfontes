import Link from "next/link";
import { StatusMessage } from "@/components/estado/status-message";
import { emitirFicha } from "@/lib/humano";
import { exigirSessao } from "@/modules/identidade/sessao";
import { ALVOS, LIMITES, type Problema, TIPOS } from "@/modules/retornos/campos";
import { lerPrefill, tokenDaMarca } from "@/modules/retornos/marca";
import {
  AJUDAS,
  AVISO_DE_LEITURA,
  MENSAGENS_DO_ENVIO,
  mensagemDeCampo,
  ROTULO_DO_ALVO,
  ROTULO_DO_TIPO,
  TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO,
} from "@/modules/retornos/textos";
import { FormularioDeRetorno, type TextosDoFormulario } from "./formulario-retorno";
import { tituloDoConteudo } from "./sobre";

// Tela de envio do Retorno do Estudante (RET-01, RET-02; AD6-02, AD6-36; UI-SPEC 06 Tela 1). Server Component: exige sessão (`exigirSessao`
// leva o anônimo à entrada e quem não consentiu ao consentimento) e lê da URL só `?tipo=&alvo=&ref=`, como pré-preenchimento validado
// (`marca.ts`): nada do que a pessoa escreve, nem parâmetro fora da forma fechada, entra na tela. Os textos vêm de `textos.ts` (o de orientação é PROVISÓRIO do dono, sem marca visual) e chegam
// prontos ao formulário cliente, que não importa o módulo de textos.
export const dynamic = "force-dynamic";
export const metadata = { title: "Enviar um retorno" };

/** A StatusMessage já abre com a palavra ("Aviso.", "Atenção.", "Feito.", "Erro."); o texto do contrato a traz inteira. */
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const PROBLEMAS: readonly Problema[] = ["vazio", "longo", "caractere", "forma"];
const CAMPOS = ["tipo", "alvo", "texto", "referencia"] as const;

function mensagens(): TextosDoFormulario["mensagens"] {
  const saida = {} as TextosDoFormulario["mensagens"];
  for (const c of CAMPOS) {
    saida[c] = Object.fromEntries(PROBLEMAS.map((p) => [p, mensagemDeCampo(c, p)]));
  }
  return saida;
}

const TEXTOS: TextosDoFormulario = {
  rotulos: {
    tipo: "Tipo do retorno",
    alvo: "Sobre o que é",
    texto: "O que você quer dizer",
    referencia: "Referência (opcional)",
  },
  ajudas: AJUDAS,
  tetos: { texto: LIMITES.texto, referencia: LIMITES.referencia },
  opcoesDoTipo: TIPOS.map((valor) => ({ valor, rotulo: ROTULO_DO_TIPO[valor] })),
  opcoesDoAlvo: ALVOS.map((valor) => ({ valor, rotulo: ROTULO_DO_ALVO[valor] })),
  mensagens: mensagens(),
  enviado: semPalavra(MENSAGENS_DO_ENVIO.enviado),
  limite: semPalavra(MENSAGENS_DO_ENVIO.limite),
  limiteDoDia: semPalavra(MENSAGENS_DO_ENVIO.limiteDoDia),
  repetido: semPalavra(MENSAGENS_DO_ENVIO.repetido),
  falha: semPalavra(MENSAGENS_DO_ENVIO.falha),
};

export default async function PaginaEnviarRetorno({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await exigirSessao();
  // Os parâmetros são SÓ pré-preenchimento ("Informar um erro"): passam pela forma fechada de `marca.ts`, o título vem do conteúdo
  // (não da URL) e o que não valer é ignorado em silêncio. O texto digitado continua fora da URL.
  const prefill = lerPrefill(await searchParams);
  const sobre = prefill.marca ? await tituloDoConteudo(prefill.marca) : null;
  const marca = sobre === null ? undefined : prefill.marca;
  const inicial: Partial<Record<"tipo" | "alvo" | "referencia", string>> = {};
  if (prefill.tipo) inicial.tipo = prefill.tipo;
  if (marca) {
    inicial.alvo = marca.alvo;
    inicial.referencia = tokenDaMarca(marca);
  } else if (prefill.alvo && !prefill.marca) {
    inicial.alvo = prefill.alvo;
  }

  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">Retorno</p>
        <h1 className="text-display">Enviar um retorno</h1>
        <p className="text-leitura">{TEXTO_DE_ORIENTACAO_DO_RETORNO_PROVISORIO}</p>
      </header>

      <StatusMessage tipo="informacao">{semPalavra(AVISO_DE_LEITURA)}</StatusMessage>

      {marca && sobre !== null ? (
        <p className="text-ui [overflow-wrap:anywhere]" data-slot="sobre-o-conteudo">
          <span className="text-label text-ink-muted">Sobre: </span>
          {sobre}
        </p>
      ) : null}

      <FormularioDeRetorno textos={TEXTOS} ficha={emitirFicha("retorno")} inicial={inicial} />

      <Link href="/retornos" className="text-ui inline-flex min-h-11 w-fit items-center underline">
        Meus retornos
      </Link>
    </div>
  );
}
