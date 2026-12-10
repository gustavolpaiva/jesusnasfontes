import Link from "next/link";
import { StatusMessage } from "@/components/estado/status-message";
import { CamposDeHumano } from "@/components/formulario/campos-de-humano";
import { exigirSessao } from "@/modules/identidade/sessao";
import { LIMITES, lerOrigemDoParametro, type Problema } from "@/modules/propostas-de-fonte/campos";
import {
  AJUDA_DO_ENDERECO,
  AVISO_DE_LEITURA,
  ENTRADAS,
  FAIXA_DE_ORIGEM,
  MENSAGENS_DO_ENVIO,
  mensagemDeCampo,
  TEXTO_DE_ORIENTACAO_PROVISORIO,
} from "@/modules/propostas-de-fonte/textos";
import { FormularioProposta, type TextosDoFormulario } from "./formulario-proposta";

// Tela de envio da Proposta de fonte (PROP-01, PROP-02; AD5-04, AD5-05, AD5-10; UI-SPEC Tela 1). Server Component: exige sessão e lê a
// origem da URL SÓ pela lista fechada (`lerOrigemDoParametro`); nenhum outro parâmetro é lido e nenhum texto da pergunta existe aqui.
// Os textos vêm de `textos.ts` (os PROVISORIO são do dono) e chegam prontos ao formulário cliente.
export const dynamic = "force-dynamic";
export const metadata = { title: "Propor uma Fonte" };

/** A StatusMessage já abre com a palavra ("Aviso.", "Atenção.", "Feito.", "Erro."); o texto do contrato a traz inteira. */
const semPalavra = (t: string) => t.replace(/^\S+\.\s+/, "");

const PROBLEMAS: readonly Problema[] = [
  "vazio",
  "longo",
  "caractere",
  "forma",
  "endereco",
  "inadequado",
];
const CAMPOS = ["autor", "titulo", "edicao", "motivo", "endereco"] as const;

function mensagens(): TextosDoFormulario["mensagens"] {
  const saida = {} as TextosDoFormulario["mensagens"];
  for (const c of CAMPOS) {
    saida[c] = Object.fromEntries(PROBLEMAS.map((p) => [p, mensagemDeCampo(c, p, "proposta")]));
  }
  return saida;
}

const TEXTOS: TextosDoFormulario = {
  rotulos: {
    autor: "Autor",
    titulo: "Título",
    edicao: "Edição",
    motivo: "Motivo",
    endereco: "Endereço (opcional)",
  },
  ajudas: {
    autor: "Quem escreveu a obra. Ex.: o nome como aparece na capa.",
    titulo: "O título da obra, no idioma em que você a conhece.",
    edicao: "Tradução, editora ou ano, para o Admin achar a mesma edição.",
    motivo: "Por que esta Fonte ajuda quem estuda. Escreva só o que o Admin precisa para decidir.",
    endereco: AJUDA_DO_ENDERECO,
  },
  tetos: {
    autor: LIMITES.autor,
    titulo: LIMITES.titulo,
    edicao: LIMITES.edicao,
    motivo: LIMITES.motivo,
    endereco: LIMITES.endereco,
  },
  mensagens: mensagens(),
  credito: {
    teto: LIMITES.creditoNomeMax,
    mensagens: Object.fromEntries(
      PROBLEMAS.map((p) => [p, mensagemDeCampo("creditoNome", p, "proposta")]),
    ),
  },
  enviada: semPalavra(MENSAGENS_DO_ENVIO.enviada),
  limite: semPalavra(MENSAGENS_DO_ENVIO.limite),
  limiteDoDia: semPalavra(MENSAGENS_DO_ENVIO.limiteDoDia),
  duplicada: semPalavra(MENSAGENS_DO_ENVIO.duplicada),
  falha: semPalavra(MENSAGENS_DO_ENVIO.falha),
};

export default async function PaginaPropor({
  searchParams,
}: {
  searchParams: Promise<{ origem?: string | string[] }>;
}) {
  await exigirSessao();
  const { origem: bruto } = await searchParams;
  const origem = lerOrigemDoParametro(bruto);

  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">Acervo</p>
        <h1 className="text-display">Propor uma Fonte</h1>
        <p className="text-leitura">{TEXTO_DE_ORIENTACAO_PROVISORIO}</p>
      </header>

      <StatusMessage tipo="informacao">{semPalavra(AVISO_DE_LEITURA)}</StatusMessage>
      {origem === "assistente" ? (
        <StatusMessage tipo="informacao">{semPalavra(FAIXA_DE_ORIGEM)}</StatusMessage>
      ) : null}

      <FormularioProposta
        origem={origem}
        textos={TEXTOS}
        humano={<CamposDeHumano escopo="proposta" />}
      />

      <Link
        href="/acervo/propostas"
        className="text-ui inline-flex min-h-11 w-fit items-center underline"
      >
        {ENTRADAS.minhasPropostas}
      </Link>
    </div>
  );
}
