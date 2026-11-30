import { readFileSync } from "node:fs";
import path from "node:path";
import { X } from "lucide-react";
import Link from "next/link";
import { parse as lerYaml } from "yaml";
import { z } from "zod";
import { ChipEstado } from "@/components/acervo/chip-estado";
import { AcoesDaRevisao } from "@/components/mapa/acoes-da-revisao";
import type { TemaDoVocabulario } from "@/components/mapa/escolha-de-tema";
import { OrigemDaLigacao } from "@/components/mapa/origem-da-ligacao";
import { AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Algarismos } from "@/components/ui/algarismos";
import { registrarErro } from "@/lib/registro";
import { dataCurta } from "@/modules/acervo/painel-fichas";
import { type ChaveDeOrigem, rotuloDaChave } from "@/modules/mapa/chaves-de-origem";
import {
  type AlvoDaLigacao,
  fraseDaDiscordancia,
  type ItemDaFila as ItemLido,
  type TextoCurto,
} from "@/modules/mapa/consultas-revisao";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { rotuloDeOrigem } from "@/modules/mapa/rotulos";
import { FILA } from "@/modules/mapa/textos";

// Um item da fila de revisão (UI-SPEC tela 7; MAPA-09). Os três verbos (confirmar, corrigir, remover) são do plano 47 e entram no
// fim do conteúdo aberto (`AcoesDaRevisao`), menos na Ligação removida, que é terminal. O gatilho (56 px, até três linhas) traz a descrição da ligação, o tipo e a visibilidade,
// e o chip de estado à direita; o conteúdo aberto traz a Passagem de origem com o texto, a ligação proposta e de onde ela veio.
// Texto de Passagem, nome e título de Tema ou de seção são dado não confiável: sempre texto do React, nunca HTML do banco.
// A visibilidade e o estado se leem por texto E forma (contorno sólido ou tracejado, ícone), nunca só por cor.

const PARTE =
  "text-label inline-flex w-fit max-w-full items-center gap-1 rounded-sm px-2 py-1 whitespace-normal [overflow-wrap:anywhere]";

const TIPO_POR_EXTENSO = { tema: "Tema", paralela: "Paralela" } as const;
const ROTULO_DO_TIPO = "Tipo";
const ROTULO_DO_METODO = "Método";
const ROTULO_DA_VERSAO = "versão do dado";

// O vocabulário fechado de Temas da correção (planos 21 e 22): lido do arquivo na renderização do item, nunca buscado pelo navegador
// (D-33: nenhuma consulta nova). Só `id` e `nome_pt` vão ao cliente. Se o arquivo não puder ser lido, a correção de Tema mostra "Nenhum
// Tema encontrado" e o erro é registrado: a fila inteira não cai por causa dele. O resultado só é guardado quando a leitura deu certo.
const CAMINHO_DO_VOCABULARIO = path.join(
  process.cwd(),
  "data",
  "mapa-ia",
  "temas-vocabulario.yaml",
);
const esquemaDoVocabulario = z.object({
  temas: z.array(z.object({ id: z.string().min(1).max(40), nome_pt: z.string().min(1) })),
});
let vocabularioEmMemoria: TemaDoVocabulario[] | null = null;

function lerVocabularioDeTemas(): TemaDoVocabulario[] {
  if (vocabularioEmMemoria) return vocabularioEmMemoria;
  try {
    const lido = esquemaDoVocabulario.parse(lerYaml(readFileSync(CAMINHO_DO_VOCABULARIO, "utf8")));
    vocabularioEmMemoria = lido.temas.map((t) => ({ id: t.id, nome: t.nome_pt }));
    return vocabularioEmMemoria;
  } catch (erro) {
    registrarErro("admin-mapa-vocabulario-de-temas", erro);
    return [];
  }
}

function semAcentoEmMinuscula(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** Os ids dos dois Temas que os modelos propuseram (a discordância traz os NOMES); o que não está no vocabulário fica de fora. */
function propostosDosModelos(
  vocabulario: readonly TemaDoVocabulario[],
  discordancia: ItemLido["discordancia"],
): string[] {
  if (!discordancia) return [];
  const ids: string[] = [];
  for (const nome of [discordancia.modeloA, discordancia.modeloB]) {
    const achado = vocabulario.find(
      (t) => semAcentoEmMinuscula(t.nome) === semAcentoEmMinuscula(nome),
    );
    if (achado && !ids.includes(achado.id)) ids.push(achado.id);
  }
  return ids;
}

function descricaoDoAlvo(alvo: AlvoDaLigacao): string {
  if (alvo.tipo === "tema") return `Tema: ${alvo.nome}`;
  const referencia = alvo.tipo === "passagem" ? alvo.referencia : (alvo.referencia ?? alvo.titulo);
  return `Passagem paralela: ${referencia}`;
}

function Visibilidade({ aparece }: { aparece: boolean }) {
  return (
    <span
      data-slot="visibilidade-da-ligacao"
      data-visibilidade={aparece ? "aparece" : "so-na-fila"}
      className={`${PARTE} text-balance border text-ink ${aparece ? "border-solid border-ink" : "border-dashed border-ink-muted"}`}
    >
      {aparece ? FILA.visibilidade.aparece : FILA.visibilidade.soNaFila}
    </span>
  );
}

// O chip é um flex (gap-1): cada filho vira um item. `Algarismos` parte "30/11/2026" em "30", "/", "11", "/", "2026" e, soltos, eles
// ficavam separados pelo `gap` ("30 / 11 / 2026") e, com o `overflow-wrap:anywhere` do chip, quebravam caractere por caractere em 320 px.
// A frase inteira vai num só item: a data fica contígua e, se a frase não couber, a quebra cai nos espaços (antes da data), nunca no meio dela.
function TextoDoEstado({ children }: { children: string }) {
  return (
    <span data-slot="texto-do-estado" className="min-w-0 [overflow-wrap:normal]">
      <Algarismos>{children}</Algarismos>
    </span>
  );
}

export function ChipDoEstado({ item }: { item: ItemLido }) {
  const quando = item.revisadoEm ? dataCurta(item.revisadoEm) : null;
  const estiloLongo = "whitespace-normal [overflow-wrap:anywhere] max-w-full";
  if (item.estado === "nao_revisada") {
    return (
      <ChipEstado tom="pendente" className={estiloLongo}>
        {FILA.estados.pendente}
      </ChipEstado>
    );
  }
  if (item.estado === "removida") {
    // Tracejado com `x`: o tom "pendente" é o tracejado do `ChipEstado`, e o ícone vai dentro.
    return (
      <ChipEstado tom="pendente" className={estiloLongo}>
        <X aria-hidden="true" strokeWidth={2} className="size-3.5 shrink-0" />
        <TextoDoEstado>{FILA.estados.removidaEm(quando ?? "")}</TextoDoEstado>
      </ChipEstado>
    );
  }
  return (
    <ChipEstado tom="concluido" className={estiloLongo}>
      <TextoDoEstado>
        {item.estado === "confirmada"
          ? FILA.estados.confirmadaEm(quando ?? "")
          : FILA.estados.corrigidaEm(quando ?? "")}
      </TextoDoEstado>
    </ChipEstado>
  );
}

function Versiculos({ texto }: { texto: TextoCurto }) {
  if (texto.versiculos.length === 0) return null;
  return (
    <p className="text-leitura [overflow-wrap:anywhere]" lang="pt-BR" data-slot="texto-da-fila">
      {texto.versiculos.map((v) => (
        <span key={v.numero}>
          <span className="text-meta text-ink-muted">{v.numero}</span> {v.texto}{" "}
        </span>
      ))}
      {texto.temMais ? "…" : null}
    </p>
  );
}

function OrigemDoItem({ item }: { item: ItemLido }) {
  const chave = item.chave as ChaveDeOrigem;
  if (item.estado === "removida") {
    // A removida não tem as quatro formas do par (ele é do Estudante): só a origem, tracejada; o estado já está no chip.
    // A chave fora da lista falha alto (T-03-52), como em `OrigemDaLigacao`.
    const metodo = rotuloDaChave(item.chave);
    return (
      <span data-slot="origem-da-ligacao" className="inline-flex max-w-full flex-wrap gap-1">
        <span
          data-slot="parte-origem"
          className={`${PARTE} border border-dashed border-ink-muted text-ink`}
        >
          {rotuloDeOrigem({ origem: "inferida", metodo })}
        </span>
      </span>
    );
  }
  return (
    <OrigemDaLigacao
      origem="inferida"
      chave={chave}
      estado={item.estado}
      revisadaEm={item.revisadoEm}
    />
  );
}

export function ItemDaFila({ item }: { item: ItemLido }) {
  const endereco = paraEndereco(item.aInicio, item.aFim);
  const alvo = item.alvo;
  const titulo = alvo.tipo === "tema" ? null : alvo.titulo;
  const referenciaDoAlvo =
    alvo.tipo === "passagem" ? alvo.referencia : alvo.tipo === "secao" ? alvo.referencia : null;
  const propostaDaPassagem = [referenciaDoAlvo, titulo].filter(Boolean).join(" · ");
  // A Ligação removida é terminal (D-06): sem ações. A de Passagem paralela não usa o vocabulário de Temas.
  const revisavel = item.estado !== "removida";
  const vocabulario = revisavel && item.tipo === "tema" ? lerVocabularioDeTemas() : [];

  return (
    <AccordionItem
      value={item.id}
      data-slot="accordion-item"
      data-ligacao={item.id}
      data-estado={item.estado}
      data-tipo={item.tipo}
      data-visibilidade={item.aparece ? "aparece" : "so-na-fila"}
    >
      <AccordionTrigger className="items-start px-0 py-3" data-slot="fila-gatilho">
        <span className="flex min-w-0 flex-1 flex-col items-start gap-2">
          <span className="text-leitura frase-do-gatilho text-left [overflow-wrap:anywhere]">
            {`${item.origemRef} → ${descricaoDoAlvo(alvo)}`}
          </span>
          <span className="flex flex-wrap items-center gap-2 text-meta text-ink-muted">
            <span>
              {ROTULO_DO_TIPO}: {TIPO_POR_EXTENSO[item.tipo]}
            </span>
            <Visibilidade aparece={item.aparece} />
          </span>
          <ChipDoEstado item={item} />
        </span>
      </AccordionTrigger>
      <AccordionContent>
        <div className="flex flex-col gap-4" data-slot="fila-conteudo">
          <section className="flex flex-col gap-2" aria-label={FILA.conteudo.passagemDeOrigem}>
            <h4 className="text-label">{FILA.conteudo.passagemDeOrigem}</h4>
            <p className="text-ui font-semibold [overflow-wrap:anywhere]">
              {item.origemRef}
              {endereco ? (
                <>
                  {" "}
                  <Link
                    href={`/passagem/${endereco}`}
                    aria-label={`${FILA.conteudo.abrirAPassagem}: ${item.origemRef}`}
                    className="inline-flex min-h-11 items-center rounded-sm font-normal underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {FILA.conteudo.abrirAPassagem}
                  </Link>
                </>
              ) : null}
            </p>
            <Versiculos texto={item.textoDeOrigem} />
          </section>
          <section className="flex flex-col gap-2" aria-label="Ligação proposta">
            {alvo.tipo === "tema" ? (
              <p className="text-ui font-semibold [overflow-wrap:anywhere]">
                {FILA.conteudo.temaProposto(alvo.nome)}
              </p>
            ) : (
              <>
                <p className="text-ui font-semibold [overflow-wrap:anywhere]">
                  {FILA.conteudo.passagemParalelaProposta(propostaDaPassagem)}
                </p>
                <Versiculos texto={alvo.texto} />
              </>
            )}
          </section>
          <section className="flex flex-col gap-2" aria-label="De onde veio">
            <OrigemDoItem item={item} />
            <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              {`${ROTULO_DO_METODO}: ${rotuloDaChave(item.chave)} · ${ROTULO_DA_VERSAO} ${item.versaoDoDado}`}
            </p>
            {item.discordancia ? (
              <p className="text-ui [overflow-wrap:anywhere]" data-slot="discordancia">
                {fraseDaDiscordancia(item.discordancia)}
              </p>
            ) : null}
          </section>
          {revisavel ? (
            <section className="flex flex-col gap-2" aria-label="Ações da revisão">
              <AcoesDaRevisao
                id={item.id}
                hash={item.hash}
                tipo={item.tipo}
                vocabulario={vocabulario}
                propostos={propostosDosModelos(vocabulario, item.discordancia)}
                temaAtual={alvo.tipo === "tema" ? alvo.id : undefined}
              />
            </section>
          ) : null}
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}
