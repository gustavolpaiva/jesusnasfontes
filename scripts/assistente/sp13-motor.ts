// Medição SP-13 (plano 04-37b): motor, modelo, custo, erro e embeddings. A guarda do plano 04-37a
// (`exigirAutorizacaoDeSpike`) é a PRIMEIRA instrução: sem token, sem flag ou fora do orçamento nenhuma
// chamada toca a rede. Só números saem (ids, contagens, classe e código inteiro); nenhum texto de
// pergunta, resposta ou trecho. JSON de contagens FORA do produto. Sem o token do dono, só o fictício.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { criarAdaptadorDeEmbeddings } from "../../src/modules/assistente/adaptador-embeddings";
import { criarAdaptadorOpenAi } from "../../src/modules/assistente/adaptador-openai";
import { type ConfiguracaoDoMotor, lerMotores } from "../../src/modules/assistente/motores";
import { neuronsDe } from "../../src/modules/assistente/neurons";
import type { ClasseDeErro, PedidoGerar } from "../../src/modules/assistente/porta";
import { DIMENSAO_DO_BGE_M3 } from "../../src/modules/assistente/porta-embeddings";
import { carregarPerguntas, RAIZ_DO_PRODUTO, saidaDentroDoProduto } from "./arnes";
import {
  type Autorizacao,
  exigirAutorizacaoDeSpike,
  MODELOS_CANDIDATOS,
  NOME_DA_VARIAVEL_DO_TOKEN,
} from "./guarda-do-token";

export const CHAVE_DO_FICTICIO = "chave-de-teste-do-ficticio";
export const CHAVE_INVALIDA_DE_PROVA = "chave-invalida-sp13";
export const MODELO_INEXISTENTE = "@cf/inexistente";
export const MODELO_DE_EMBEDDINGS = "@cf/baai/bge-m3";
export const MAX_TOKENS_DA_MEDICAO = 256;

export const USO =
  "uso: sp13-motor --perguntas <arquivo> [--saida <pasta>] [--modelo <candidato>] [--max-perguntas 1-10] [--contra-ficticia <url> | --confirmo-token-real]";

const SAIDA_PADRAO = path.resolve(
  RAIZ_DO_PRODUTO,
  "..",
  ".planning",
  "phases",
  "04-assistente",
  "medicoes",
  "execucoes",
);

const FLAGS_PROPRIAS = ["--perguntas", "--saida"] as const;

export type UsoMedido = { entrada: number | null; saida: number | null; total: number | null };

export type ErroMedido = {
  classe: ClasseDeErro | "ok";
  codigo: number | null;
  http: number | null;
};

export type VariacaoThinking = { contentNulo: number; usage: UsoMedido | null };

export type RelatorioSp13 = {
  modelos: Record<
    string,
    {
      ids: string[];
      n: number;
      usage: { media: UsoMedido; maximo: UsoMedido };
      neurons: { mediaPelaTabela: number; maximoPelaTabela: number; razaoComUsage: number };
      contentNulo: number;
      finishReason: Record<string, number>;
      latencia: { mediaMs: number; maximoMs: number };
      enableThinking: { ligado: VariacaoThinking; desligado: VariacaoThinking };
      campoDoTeto: {
        max_tokens: { http: number | null };
        max_completion_tokens: { http: number | null };
      };
    }
  >;
  erros: { modeloInexistente: ErroMedido; chaveInvalida: ErroMedido };
  embeddings: { dimensao: number; norma: number; usage: UsoMedido } | null;
};

export type SaidaSp13 = {
  codigo: 0 | 1 | 2;
  stdout?: string;
  stderr?: string;
  relatorio?: RelatorioSp13;
};

type Fase =
  | "principal"
  | "thinking-on"
  | "teto-completion"
  | "erro-modelo"
  | "erro-chave"
  | "embeddings";

type Observacao = {
  fase: Fase;
  http: number;
  usage: UsoMedido | null;
  contentNulo: boolean;
  finishReason: "stop" | "length" | "outro" | null;
  codigoDeErro: number | null;
  latenciaMs: number;
  enableThinking: boolean | null;
  campoDoTeto: "max_tokens" | "max_completion_tokens" | null;
  rota: "chat" | "embeddings" | "outra";
};

function lerFlag(
  argumentos: readonly string[],
  nome: (typeof FLAGS_PROPRIAS)[number],
): string | null {
  for (let i = 0; i < argumentos.length; i++) {
    const a = argumentos[i];
    if (typeof a !== "string") continue;
    if (a === nome) {
      const v = argumentos[i + 1];
      return typeof v === "string" && !v.startsWith("--") ? v : null;
    }
    if (a.startsWith(`${nome}=`)) return a.slice(nome.length + 1);
  }
  return null;
}

function inteiro(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

function usoDeJson(json: unknown): UsoMedido | null {
  if (json === null || typeof json !== "object") return null;
  const u = (json as { usage?: unknown }).usage;
  if (u === null || typeof u !== "object") return null;
  const r = u as Record<string, unknown>;
  const entrada = inteiro(r.prompt_tokens);
  const saida = inteiro(r.completion_tokens);
  const total = inteiro(r.total_tokens);
  if (entrada === null && saida === null && total === null) return null;
  return { entrada, saida, total };
}

function codigoDeErroDeJson(json: unknown): number | null {
  if (json === null || typeof json !== "object") return null;
  const erros = (json as { errors?: unknown }).errors;
  const primeiro = Array.isArray(erros) ? erros[0] : undefined;
  if (primeiro === null || typeof primeiro !== "object") return null;
  const codigo = (primeiro as { code?: unknown }).code;
  return typeof codigo === "number" && Number.isInteger(codigo) ? codigo : null;
}

function lerCorpoDoPedido(init?: RequestInit): {
  enableThinking: boolean | null;
  campoDoTeto: "max_tokens" | "max_completion_tokens" | null;
  rota: "chat" | "embeddings" | "outra";
} {
  let enableThinking: boolean | null = null;
  let campoDoTeto: "max_tokens" | "max_completion_tokens" | null = null;
  const bruto = init?.body;
  if (typeof bruto !== "string") return { enableThinking, campoDoTeto, rota: "outra" };
  let json: unknown;
  try {
    json = JSON.parse(bruto);
  } catch {
    return { enableThinking, campoDoTeto, rota: "outra" };
  }
  if (json === null || typeof json !== "object")
    return { enableThinking, campoDoTeto, rota: "outra" };
  const o = json as Record<string, unknown>;
  if ("input" in o) return { enableThinking, campoDoTeto, rota: "embeddings" };
  if (!("messages" in o)) return { enableThinking, campoDoTeto, rota: "outra" };
  if ("max_completion_tokens" in o) campoDoTeto = "max_completion_tokens";
  else if ("max_tokens" in o) campoDoTeto = "max_tokens";
  const kwargs = o.chat_template_kwargs;
  if (kwargs !== null && typeof kwargs === "object" && !Array.isArray(kwargs)) {
    const t = (kwargs as { enable_thinking?: unknown }).enable_thinking;
    if (typeof t === "boolean") enableThinking = t;
  }
  return { enableThinking, campoDoTeto, rota: "chat" };
}

function observacaoDe(
  fase: Fase,
  http: number,
  latenciaMs: number,
  texto: string,
  init?: RequestInit,
): Observacao {
  const pedido = lerCorpoDoPedido(init);
  let json: unknown = null;
  try {
    json = JSON.parse(texto);
  } catch {
    json = null;
  }
  const escolha =
    json !== null && typeof json === "object" ? (json as { choices?: unknown }).choices : undefined;
  const primeira = Array.isArray(escolha) ? escolha[0] : undefined;
  const conteudo =
    primeira !== null && typeof primeira === "object"
      ? (primeira as { message?: { content?: unknown } }).message?.content
      : undefined;
  const fimBruto =
    primeira !== null && typeof primeira === "object"
      ? (primeira as { finish_reason?: unknown }).finish_reason
      : undefined;
  const finishReason: Observacao["finishReason"] =
    fimBruto === "stop" || fimBruto === "length"
      ? fimBruto
      : typeof fimBruto === "string"
        ? "outro"
        : null;
  return {
    fase,
    http,
    usage: usoDeJson(json),
    contentNulo: conteudo === null,
    finishReason,
    codigoDeErro: codigoDeErroDeJson(json),
    latenciaMs,
    enableThinking: pedido.enableThinking,
    campoDoTeto: pedido.campoDoTeto,
    rota: pedido.rota,
  };
}

function envolverFetch(
  base: typeof fetch,
  faseDe: () => Fase,
  destino: Observacao[],
): typeof fetch {
  return (async (input, init) => {
    const inicio = Date.now();
    const resp = await base(input, init);
    const latenciaMs = Date.now() - inicio;
    const texto = await resp.clone().text();
    destino.push(observacaoDe(faseDe(), resp.status, latenciaMs, texto, init));
    return new Response(texto, {
      status: resp.status,
      statusText: resp.statusText,
      headers: resp.headers,
    });
  }) as typeof fetch;
}

function media(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function maximo(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : Math.max(...xs);
}

function usoAgregado(usos: readonly UsoMedido[]): { media: UsoMedido; maximo: UsoMedido } {
  const entradas = usos.map((u) => u.entrada).filter((n): n is number => n !== null);
  const saidas = usos.map((u) => u.saida).filter((n): n is number => n !== null);
  const totais = usos.map((u) => u.total).filter((n): n is number => n !== null);
  return {
    media: {
      entrada: entradas.length === 0 ? null : media(entradas),
      saida: saidas.length === 0 ? null : media(saidas),
      total: totais.length === 0 ? null : media(totais),
    },
    maximo: {
      entrada: entradas.length === 0 ? null : maximo(entradas),
      saida: saidas.length === 0 ? null : maximo(saidas),
      total: totais.length === 0 ? null : maximo(totais),
    },
  };
}

function variacaoDe(obs: readonly Observacao[]): VariacaoThinking {
  const usos = obs.map((o) => o.usage).filter((u): u is UsoMedido => u !== null);
  return {
    contentNulo: obs.filter((o) => o.contentNulo).length,
    usage: usos[0] ?? null,
  };
}

function pedidoDe(texto: string): PedidoGerar {
  return {
    mensagens: [{ papel: "user", conteudo: texto }],
    maxTokens: MAX_TOKENS_DA_MEDICAO,
    temperatura: 0,
    sinal: AbortSignal.timeout(15_000),
  };
}

export const TIMEOUT_DA_MEDICAO_MS = 15_000;

export type ConfiguracaoAutorizada =
  | {
      ok: true;
      /** O ÚNICO motor da medição: URL, chave (por nome) e modelo vêm da autorização, nunca soltos do ambiente. */
      config: ConfiguracaoDoMotor;
      /** O ambiente que o motor/adaptador recebe: `ASSISTENTE_MOTORES` refeita, chave e marcador de loopback conforme o modo. */
      ambiente: Record<string, string | undefined>;
    }
  | { ok: false; motivo: string };

/**
 * Monta a configuração do motor A PARTIR da autorização da guarda (pós-Codex 04-37b), a única via de URL, chave e modelo:
 * - fictício: URL = `urlFicticia`, chave = a do fictício (a do ambiente nunca sai), modelo = `--modelo` ou o primeiro candidato;
 *   a configuração do ambiente é ignorada por inteiro, e o loopback http só é aberto na cópia do ambiente que o motor recebe;
 * - real: a configuração VALIDADA do provedor (`ASSISTENTE_MOTORES`, https, chave pela variável do token) fornece a URL; só o primeiro
 *   motor vale (uma medição = um modelo, sem cadeia de reserva que responda no lugar) e `--modelo` o substitui; ausente ou inválida
 *   recusa com motivo constante (nunca o valor lido).
 */
export function configuracaoDaAutorizacao(
  autorizacao: Extract<Autorizacao, { ok: true }>,
  ambiente: Readonly<Record<string, string | undefined>>,
): ConfiguracaoAutorizada {
  const ficticio = autorizacao.modo === "ficticio";
  let base: ConfiguracaoDoMotor;
  if (ficticio) {
    base = {
      id: "medicao",
      baseUrl: autorizacao.urlFicticia,
      modelo: autorizacao.modelo ?? MODELOS_CANDIDATOS[0],
      nomeDaVariavelDaChave: NOME_DA_VARIAVEL_DO_TOKEN,
      timeoutMs: TIMEOUT_DA_MEDICAO_MS,
      embeddings: { modelo: MODELO_DE_EMBEDDINGS, dimensao: DIMENSAO_DO_BGE_M3 },
    };
  } else {
    let lista: ConfiguracaoDoMotor[];
    try {
      lista = lerMotores({ ...ambiente }, { aceitarLoopbackHttp: false });
    } catch {
      return { ok: false, motivo: "RECUSADO: configuracao-do-provedor-invalida" };
    }
    const primeiro = lista[0];
    if (primeiro === undefined)
      return { ok: false, motivo: "RECUSADO: configuracao-do-provedor-ausente" };
    if (primeiro.nomeDaVariavelDaChave !== NOME_DA_VARIAVEL_DO_TOKEN)
      return { ok: false, motivo: "RECUSADO: configuracao-do-provedor-invalida" };
    base = autorizacao.modelo === null ? primeiro : { ...primeiro, modelo: autorizacao.modelo };
  }
  const serializada = JSON.stringify([base]);
  try {
    lerMotores({ ASSISTENTE_MOTORES: serializada }, { aceitarLoopbackHttp: ficticio });
  } catch {
    return { ok: false, motivo: "RECUSADO: configuracao-do-provedor-invalida" };
  }
  const doMotor: Record<string, string | undefined> = {
    ...ambiente,
    ASSISTENTE_MOTORES: serializada,
  };
  if (ficticio) {
    doMotor[NOME_DA_VARIAVEL_DO_TOKEN] = CHAVE_DO_FICTICIO;
    doMotor.JNF_E2E = "1";
    delete doMotor.VERCEL_ENV;
  } else {
    delete doMotor.JNF_E2E;
  }
  return { ok: true, config: base, ambiente: doMotor };
}

function normaDe(vetor: readonly number[]): number {
  return Math.sqrt(vetor.reduce((s, x) => s + x * x, 0));
}

export async function executar(
  argumentos: readonly string[],
  opcoes: {
    ambiente?: Readonly<Record<string, string | undefined>>;
    fetch?: typeof fetch;
    raizDoProduto?: string;
  } = {},
): Promise<SaidaSp13> {
  const ambiente = opcoes.ambiente ?? process.env;
  const autorizacao = exigirAutorizacaoDeSpike({ ambiente, argumentos });
  if (!autorizacao.ok) {
    console.error(autorizacao.motivo);
    return { codigo: 2, stderr: autorizacao.motivo };
  }

  const caminhoPerguntas = lerFlag(argumentos, "--perguntas");
  if (caminhoPerguntas === null || caminhoPerguntas === "") {
    console.error(USO);
    return { codigo: 2, stderr: USO };
  }
  const raiz = opcoes.raizDoProduto ?? RAIZ_DO_PRODUTO;
  const caminhoSaida = path.resolve(lerFlag(argumentos, "--saida") ?? SAIDA_PADRAO);
  if (saidaDentroDoProduto(caminhoSaida, raiz)) {
    console.error("RECUSADO: saida dentro do produto");
    return { codigo: 2, stderr: "RECUSADO: saida dentro do produto" };
  }

  let bytes: string;
  try {
    bytes = readFileSync(path.resolve(caminhoPerguntas), "utf8");
  } catch {
    console.error("REPROVADO arquivo: ilegível");
    return { codigo: 1, stderr: "REPROVADO arquivo: ilegível" };
  }
  const lidas = carregarPerguntas(bytes);
  if (!lidas.ok) {
    const msg = lidas.linhas[0] ?? "REPROVADO arquivo";
    console.error(msg);
    return { codigo: 1, stderr: msg };
  }
  const abertas = lidas.perguntas.filter((p) => p.grupo === "aberto");
  const amostra = abertas.slice(0, autorizacao.maxPerguntas);
  if (amostra.length === 0) {
    console.error("RECUSADO: amostra-vazia");
    return { codigo: 2, stderr: "RECUSADO: amostra-vazia" };
  }

  const configurada = configuracaoDaAutorizacao(autorizacao, ambiente);
  if (!configurada.ok) {
    console.error(configurada.motivo);
    return { codigo: 2, stderr: configurada.motivo };
  }
  const baseUrl = configurada.config.baseUrl;
  const ambienteAdaptador = configurada.ambiente;
  const observacoes: Observacao[] = [];
  let fase: Fase = "principal";
  const fetchObs = envolverFetch(
    opcoes.fetch ?? globalThis.fetch.bind(globalThis),
    () => fase,
    observacoes,
  );
  // O modelo medido vem da MESMA fonte que o do SP-14: a configuração autorizada (guarda + --modelo); nunca de lista fixa.
  const candidatos = [configurada.config.modelo];
  const relatorio: RelatorioSp13 = {
    modelos: {},
    erros: {
      modeloInexistente: { classe: "ok", codigo: null, http: null },
      chaveInvalida: { classe: "ok", codigo: null, http: null },
    },
    embeddings: null,
  };

  const primeira = amostra[0];
  if (primeira === undefined) {
    console.error("RECUSADO: amostra-vazia");
    return { codigo: 2, stderr: "RECUSADO: amostra-vazia" };
  }

  for (const modelo of candidatos) {
    const ids = amostra.map((p) => p.id);
    const cfg = {
      id: "sp13",
      baseUrl,
      modelo,
      nomeDaVariavelDaChave: NOME_DA_VARIAVEL_DO_TOKEN,
      timeoutMs: 15_000,
      parametrosExtras: { enableThinking: false as const },
    };

    fase = "principal";
    const porta = criarAdaptadorOpenAi(cfg, { ambiente: ambienteAdaptador, fetch: fetchObs });
    // Chamada principal que falha (token revogado, 401, 5xx, timeout) NUNCA vira medição (04-38, Codex MEDIA): `n` seguiria o da amostra e
    // os neurons sairiam zero com código 0. Qualquer falha invalida a execução inteira, sem gravar relatório.
    const falhasPrincipais: string[] = [];
    for (const p of amostra) {
      const r = await porta.gerar(pedidoDe(p.pergunta));
      if (!r.ok) falhasPrincipais.push(r.erro.classe);
    }
    if (falhasPrincipais.length > 0) {
      const motivo = `RECUSADO: medicao-invalida (chamada principal falhou ${falhasPrincipais.length} de ${amostra.length}; classes: ${[...new Set(falhasPrincipais)].join(",")})`;
      console.error(motivo);
      return { codigo: 1, stderr: motivo };
    }

    fase = "thinking-on";
    const portaLigado = criarAdaptadorOpenAi(
      { ...cfg, parametrosExtras: { enableThinking: true } },
      { ambiente: ambienteAdaptador, fetch: fetchObs },
    );
    await portaLigado.gerar(pedidoDe(primeira.pergunta));

    fase = "teto-completion";
    const portaTeto = criarAdaptadorOpenAi(
      { ...cfg, campoDeMaxTokens: "max_completion_tokens" },
      { ambiente: ambienteAdaptador, fetch: fetchObs },
    );
    await portaTeto.gerar(pedidoDe(primeira.pergunta));

    const principal = observacoes.filter((o) => o.fase === "principal" && o.rota === "chat");
    const usos = principal.map((o) => o.usage).filter((u): u is UsoMedido => u !== null);
    // Resposta sem `usage` do provedor (ou observação a menos) também não é medição de uso: nunca vira neurons zero.
    // `usage` incompleto (só `total_tokens`) também não mede custo: entrada e saída ausentes virariam zero neurons.
    const incompletos = usos.filter((u) => u.entrada === null || u.saida === null).length;
    if (usos.length !== amostra.length || incompletos > 0) {
      const motivo = `RECUSADO: medicao-invalida (uso do provedor ausente ou incompleto em ${amostra.length - usos.length + incompletos} de ${amostra.length} chamadas principais)`;
      console.error(motivo);
      return { codigo: 1, stderr: motivo };
    }
    const agregado = usoAgregado(usos);
    const neurons = usos.map((u) => neuronsDe(modelo, u.entrada ?? 0, u.saida ?? 0));
    const totalMedio = agregado.media.total ?? 0;
    const mediaNeurons = media(neurons);
    const finishReason: Record<string, number> = {};
    for (const o of principal) {
      if (o.finishReason === null) continue;
      finishReason[o.finishReason] = (finishReason[o.finishReason] ?? 0) + 1;
    }
    const tetoMax = principal.find((o) => o.campoDoTeto === "max_tokens");
    const tetoCompletion = observacoes.find((o) => o.fase === "teto-completion");
    relatorio.modelos[modelo] = {
      ids,
      n: ids.length,
      usage: agregado,
      neurons: {
        mediaPelaTabela: mediaNeurons,
        maximoPelaTabela: maximo(neurons),
        razaoComUsage: totalMedio === 0 ? 0 : mediaNeurons / totalMedio,
      },
      contentNulo: principal.filter((o) => o.contentNulo).length,
      finishReason,
      latencia: {
        mediaMs: media(principal.map((o) => o.latenciaMs)),
        maximoMs: maximo(principal.map((o) => o.latenciaMs)),
      },
      enableThinking: {
        ligado: variacaoDe(observacoes.filter((o) => o.fase === "thinking-on")),
        desligado: variacaoDe(principal),
      },
      campoDoTeto: {
        max_tokens: { http: tetoMax?.http ?? null },
        max_completion_tokens: { http: tetoCompletion?.http ?? null },
      },
    };
  }

  if (autorizacao.modo === "ficticio") {
    const modeloErro = candidatos[0] ?? MODELOS_CANDIDATOS[0] ?? MODELO_INEXISTENTE;
    const cfgErro = {
      id: "sp13",
      baseUrl,
      modelo: MODELO_INEXISTENTE,
      nomeDaVariavelDaChave: NOME_DA_VARIAVEL_DO_TOKEN,
      timeoutMs: 15_000,
    };
    fase = "erro-modelo";
    const rModelo = await criarAdaptadorOpenAi(cfgErro, {
      ambiente: ambienteAdaptador,
      fetch: fetchObs,
    }).gerar(pedidoDe("x"));
    const obsModelo = observacoes.findLast((o) => o.fase === "erro-modelo");
    relatorio.erros.modeloInexistente = {
      classe: rModelo.ok ? "ok" : rModelo.erro.classe,
      codigo: obsModelo?.codigoDeErro ?? null,
      http: rModelo.ok ? 200 : (rModelo.erro.http ?? obsModelo?.http ?? null),
    };

    fase = "erro-chave";
    const rChave = await criarAdaptadorOpenAi(
      { ...cfgErro, modelo: modeloErro },
      {
        ambiente: { ...ambienteAdaptador, [NOME_DA_VARIAVEL_DO_TOKEN]: CHAVE_INVALIDA_DE_PROVA },
        fetch: fetchObs,
      },
    ).gerar(pedidoDe("x"));
    const obsChave = observacoes.findLast((o) => o.fase === "erro-chave");
    relatorio.erros.chaveInvalida = {
      classe: rChave.ok ? "ok" : rChave.erro.classe,
      codigo: obsChave?.codigoDeErro ?? null,
      http: rChave.ok ? 200 : (rChave.erro.http ?? obsChave?.http ?? null),
    };
  }

  fase = "embeddings";
  const emb = await criarAdaptadorDeEmbeddings(
    {
      id: "sp13",
      baseUrl,
      modelo: MODELO_DE_EMBEDDINGS,
      nomeDaVariavelDaChave: NOME_DA_VARIAVEL_DO_TOKEN,
      timeoutMs: 15_000,
      dimensao: DIMENSAO_DO_BGE_M3,
    },
    { ambiente: ambienteAdaptador, fetch: fetchObs },
  ).embutir(["medida"], AbortSignal.timeout(15_000));
  if (emb.ok) {
    const vetor = emb.valor.vetores[0] ?? [];
    relatorio.embeddings = {
      dimensao: vetor.length,
      norma: normaDe(vetor),
      usage: {
        entrada: emb.valor.uso.entrada,
        saida: emb.valor.uso.saida,
        total: emb.valor.uso.total,
      },
    };
  }

  mkdirSync(caminhoSaida, { recursive: true });
  const destino = path.join(caminhoSaida, `sp13-${Date.now()}.json`);
  writeFileSync(destino, `${JSON.stringify(relatorio)}\n`, { mode: 0o600 });
  const stdout = `arquivo=${destino}`;
  console.log(stdout);
  return { codigo: 0, stdout, relatorio };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  executar(process.argv.slice(2)).then(
    (s) => {
      process.exitCode = s.codigo;
    },
    () => {
      console.error("FALHA: erro inesperado da medicao (detalhe omitido de proposito)");
      process.exitCode = 1;
    },
  );
}
