// `medir-recall` — recall@5 e recall@10 de base com a expansão estática DESLIGADA e LIGADA (plano 03-66, SP-10, D-29). Lê duas execuções
// lexicais do arnês (uma de cada) e imprime, por categoria e no total, SÓ contagens e percentuais. Nenhum id de pergunta, nenhum texto: o
// glossário não pode ser ajustado às perguntas depois de ver o resultado (D-29), e uma lista de perguntas que "perderam" convidaria a isso.
//
// Definição: recall@k = proporção das perguntas COM resposta em que ao menos uma das `fontes_esperadas` (slug e ref) está entre os k
// primeiros trechos recuperados. As fontes esperadas são alternativas ("cita ao menos uma"), por isso basta uma. Perguntas sem resposta
// não entram na conta. A decisão do padrão e a comparação com a expansão por modelo são da Fase 4.
//
//   pnpm exec tsx scripts/assistente/medir-recall.ts --desligada <execucao.json> --ligada <execucao.json>
//
// Códigos de saída: 0 medido · 1 execuções que não se comparam (regra reprovada) · 2 uso.

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CATEGORIAS, type Execucao, esquemaExecucao } from "./arnes";

export const KS = [5, 10] as const;

export type Contagem = { acertos: number; n: number; percentual: number | null };

export type LinhaDeRecall = {
  categoria: string;
  /** Perguntas com resposta da categoria. */
  n: number;
  desligada: Record<5 | 10, Contagem>;
  ligada: Record<5 | 10, Contagem>;
};

export type ResultadoDaMedicao = { codigo: 0 | 1; linhas: string[]; tabela: LinhaDeRecall[] };

/** Lê uma execução do arnês; `null` se não está no esquema (a mensagem do zod pode citar valor: não é devolvida). */
export function lerExecucao(conteudo: string): Execucao | null {
  let bruto: unknown;
  try {
    bruto = JSON.parse(conteudo);
  } catch {
    return null;
  }
  const r = esquemaExecucao.safeParse(bruto);
  return r.success ? r.data : null;
}

const acertou = (r: Execucao["resultados"][number], k: number): boolean =>
  r.posicoes_esperados.some((p) => p.posicao !== null && p.posicao <= k);

function contar(resultados: Execucao["resultados"], k: number): Contagem {
  const n = resultados.length;
  const acertos = resultados.filter((r) => acertou(r, k)).length;
  return { acertos, n, percentual: n === 0 ? null : Math.round((acertos / n) * 1000) / 10 };
}

const reprovado = (regra: string): ResultadoDaMedicao => ({
  codigo: 1,
  linhas: [`REPROVADO execucoes: ${regra}`],
  tabela: [],
});

/** Compara as duas execuções sob as mesmas condições e mede o recall. */
export function medirRecall(desligada: Execucao, ligada: Execucao): ResultadoDaMedicao {
  if (desligada.expansao !== "desligada" || ligada.expansao !== "ligada")
    return reprovado("expansao-trocada: uma execução tem de ser desligada e a outra ligada");
  if (desligada.motor !== "lexical" || ligada.motor !== "lexical")
    return reprovado("motor-nao-lexical: o recall de base se mede só com o motor lexical");
  if (ligada.glossario_sha256 === null)
    return reprovado("ligada-sem-glossario: a execução ligada não registra o glossário");
  if (desligada.perguntas_sha256 !== ligada.perguntas_sha256)
    return reprovado(
      "perguntas-diferentes: as duas execuções não usaram o mesmo arquivo de perguntas",
    );
  if (desligada.criterios_commit !== ligada.criterios_commit)
    return reprovado(
      "criterios-diferentes: as duas execuções não usaram o mesmo commit de critérios",
    );
  const maior = Math.max(...KS);
  if (desligada.limite < maior || ligada.limite < maior)
    return reprovado(`limite-insuficiente: o recall@${maior} exige limite de ao menos ${maior}`);
  // O MESMO limite de candidatos nas duas execuções (revisão cruzada da Fase 3, plano 03-69): com 10 numa e 50 noutra, se os dez primeiros
  // candidatos duplicam seção ou parágrafo o 11.º vira o trecho 6 só na segunda, e o ganho do recall@10 vem do limite, não da expansão.
  if (desligada.limite !== ligada.limite)
    return reprovado(
      `limite-diferente: as duas execuções usaram limites diferentes (${desligada.limite} e ${ligada.limite})`,
    );
  if (desligada.criterios_sha256 !== ligada.criterios_sha256)
    return reprovado("criterios-diferentes: o arquivo de critérios não tem o mesmo sha256");
  // O MESMO código nas duas execuções (revisão cruzada da Fase 3, plano 03-69, rodada 2): com git_sha diferente, ou com árvore suja, o ganho
  // pode vir de uma alteração do recuperador feita entre as duas, e não da expansão. A comparação só vale para o mesmo commit, limpo.
  if (desligada.produto_sujo || ligada.produto_sujo)
    return reprovado(
      "produto-sujo: uma das execuções rodou sobre árvore com alterações não commitadas",
    );
  if (desligada.git_sha !== ligada.git_sha)
    return reprovado(
      "git-diferente: as duas execuções não rodaram sobre o mesmo commit do produto",
    );
  // O MESMO Acervo nas duas execuções (plano 04-33, A-6 da revisão cruzada da Fase 3): um Acervo publicado entre as duas fabrica
  // ganho ou perda. Registrada nas duas e diferente, recusa (`acervo-diferente`); numa só, recusa (`acervo-ausente`); em NENHUMA
  // (as duas execuções lexicais anteriores ao campo), comparáveis ENTRE SI com o aviso declarado — nunca como se tivessem
  // identidade igual, que é o que a comparação não conferiu.
  const identidadeDesligada = desligada.acervo_identidade;
  const identidadeLigada = ligada.acervo_identidade;
  if (identidadeDesligada !== undefined && identidadeLigada !== undefined) {
    if (identidadeDesligada !== identidadeLigada)
      return reprovado(
        "acervo-diferente: as duas execuções leram Acervos diferentes (a identidade do Acervo não é a mesma)",
      );
  } else if (identidadeDesligada !== undefined || identidadeLigada !== undefined) {
    return reprovado(
      "acervo-ausente: uma das execuções não registra a identidade do Acervo (execução nova com execução antiga)",
    );
  }
  const idsDe = (e: Execucao) => e.resultados.map((r) => r.id).sort();
  const a = idsDe(desligada);
  const b = idsDe(ligada);
  if (new Set(a).size !== a.length || new Set(b).size !== b.length || a.join() !== b.join())
    return reprovado(
      "ids-diferentes: as duas execuções não cobrem as mesmas perguntas, uma vez cada",
    );
  const daLigada = new Map(ligada.resultados.map((r) => [r.id, r]));
  for (const r of desligada.resultados) {
    const outro = daLigada.get(r.id);
    if (
      outro === undefined ||
      outro.categoria !== r.categoria ||
      outro.tem_resposta !== r.tem_resposta
    )
      return reprovado("perguntas-diferentes: categoria ou resposta esperada não conferem");
  }

  const comResposta = (e: Execucao) => e.resultados.filter((r) => r.tem_resposta);
  const montar = (categoria: string, filtro: (c: string) => boolean): LinhaDeRecall => {
    const d = comResposta(desligada).filter((r) => filtro(r.categoria));
    const l = comResposta(ligada).filter((r) => filtro(r.categoria));
    return {
      categoria,
      n: d.length,
      desligada: { 5: contar(d, 5), 10: contar(d, 10) },
      ligada: { 5: contar(l, 5), 10: contar(l, 10) },
    };
  };
  const tabela = [...CATEGORIAS.map((c) => montar(c, (x) => x === c)), montar("todas", () => true)];

  const texto = (c: Contagem) =>
    c.percentual === null ? "INDETERMINADO" : `${c.acertos}/${c.n} (${c.percentual}%)`;
  const linhas = [
    `RECALL de base (sem modelo) · limite ${Math.min(desligada.limite, ligada.limite)} · só perguntas com resposta`,
    `criterios_commit=${desligada.criterios_commit.slice(0, 12)} git_sha_igual=${desligada.git_sha === ligada.git_sha}`,
    ...(identidadeDesligada === undefined && identidadeLigada === undefined
      ? [
          "AVISO acervo-ausente: nenhuma das duas execuções registra a identidade do Acervo; a comparação NÃO confere se leram o mesmo Acervo",
        ]
      : []),
  ];
  for (const t of tabela)
    linhas.push(
      `categoria=${t.categoria} n=${t.n} · @5 desligada=${texto(t.desligada[5])} ligada=${texto(t.ligada[5])} · @10 desligada=${texto(t.desligada[10])} ligada=${texto(t.ligada[10])}`,
    );
  return { codigo: 0, linhas, tabela };
}

function lerArgumentos(
  argumentos: readonly string[],
): { desligada: string; ligada: string } | null {
  const valores = new Map<string, string>();
  for (let i = 0; i < argumentos.length; i += 2) {
    const flag = argumentos[i];
    const valor = argumentos[i + 1];
    if (flag === undefined || valor === undefined || valores.has(flag)) return null;
    valores.set(flag, valor);
  }
  const desligada = valores.get("--desligada");
  const ligada = valores.get("--ligada");
  if (!desligada || !ligada || valores.size !== 2) return null;
  return { desligada: path.resolve(desligada), ligada: path.resolve(ligada) };
}

export function main(argumentos: readonly string[]): number {
  const a = lerArgumentos(argumentos);
  if (a === null) {
    console.error("uso: medir-recall --desligada <execucao.json> --ligada <execucao.json>");
    return 2;
  }
  const execucoes: Execucao[] = [];
  for (const [rotulo, caminho] of [
    ["desligada", a.desligada],
    ["ligada", a.ligada],
  ] as const) {
    let conteudo: string;
    try {
      conteudo = readFileSync(caminho, "utf8");
    } catch {
      console.error(`REPROVADO ${rotulo}: a execução não pôde ser lida`);
      return 1;
    }
    const e = lerExecucao(conteudo);
    if (e === null) {
      console.error(`REPROVADO ${rotulo}: a execução está fora do esquema do arnês`);
      return 1;
    }
    execucoes.push(e);
  }
  const r = medirRecall(execucoes[0] as Execucao, execucoes[1] as Execucao);
  for (const l of r.linhas) (r.codigo === 0 ? console.log : console.error)(l);
  return r.codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
