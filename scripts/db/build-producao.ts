import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// Passo de build de produção (decisão O-3, ramo build-e-editor-sql). Roda ANTES do `next build`, pelo
// script `vercel-build`, e só quando VERCEL_ENV é exatamente "production": Preview e máquina local
// imprimem "pulado" e saem 0, sem ler credencial nem abrir conexão — com uma única exceção, o ensaio em
// Preview (abaixo).
//
// Em produção roda, nesta ordem, os mesmos comandos que existem para uso manual, cada um idempotente:
//   1. migrações (--ambiente producao): trava consultiva, lock_timeout, uma transação por migração,
//      livro com sha256 e o marcador `producao` em acervo.ambiente (sem ele o app recusa toda consulta);
//   2. Bíblia: baixa no commit fixado e confere o sha256 contra o lock ANTES de abrir conexão;
//   3. conteúdo: Estudos, Trilhas, afirmações e perguntas (contagens 8, 30 e 89 conferidas);
//   4. Acervo: carrega as Fontes SÓ dos derivados versionados (`data/acervo-derivados/*.json`), e o
//      carregador confere sha256, bytes e orçamento do lock ANTES de abrir conexão. Sem rede nenhuma: o
//      build não baixa nem deriva nada (CCEL, Gutenberg, GitHub e gospels.net não são contatados, então
//      a produção não falha nem fica lenta quando um deles cai). Atualizar um texto de Fonte é passo de
//      desenvolvedor (`acervo:baixar --fixar`, `acervo:derivar` e o commit do derivado e dos locks).
//      O passo NUNCA apaga (o que sumiu do derivado fica; remover é `acervo:load --remover <ids>` à mão), NUNCA leva
//      uma Fonte para trás (o banco guarda a revisão do derivado de que a Fonte veio, e um build de uma versão anterior
//      pula a Fonte com aviso, saída 0) e recusa, sem escrever, a Fonte que escreveria mais que o teto de unidades
//      (recusada, saída 3, tolerada como aviso);
//   5. Fichas e Graus revisados por IA: carrega as fichas e as propostas de Grau e de Citação SÓ dos arquivos versionados
//      (`data/acervo-ia`), com o mesmo desenho do passo do Acervo (lock conferido antes da conexão, idempotente, sem rede, nunca
//      apaga, nunca leva o conteúdo para trás, recusa com o código 3 a ficha que um Admin verificou ou o que passaria do teto)
//      e as publica como "revisadas por IA", pelas funções do banco que só o papel de carga executa. Nunca marca nada como
//      verificado nem aprovado;
//   6. Temas: carrega o índice editorial e as notas conferidas, depois dos Estudos e dos alvos das Citações;
//      alvo ausente sai 3 e vira aviso, sem interromper o build;
//   7. Mapa (plano 03-16): carrega os conjuntos do Mapa SÓ dos derivados e dos dados de IA versionados
//      (`data/mapa-derivados`, `data/mapa-ia`), com o mesmo desenho do passo do Acervo: os dois locks e o crédito de cada
//      conjunto conferidos ANTES de abrir conexão, uma transação sob trava própria, no ambiente marcado, e a geração
//      monótona (um build antigo nunca escreve por cima de um mais novo; ele pula o alvo com aviso, saída 0). Sem rede e
//      sem credencial nova (só o papel de carga). Nunca apaga. Passo novo do Mapa entra em `scripts/mapa/passos.ts`;
//   8. Vetores do Acervo (plano 04-25, ASST-04): `scripts/assistente/vetorizar.ts`. É o ÚNICO passo que usa a rede, e só quando
//      `CLOUDFLARE_API_TOKEN` existe no ambiente do build (o dono o põe pelo Sync do cofre, ou não põe): sem o token o passo sai 0
//      sem abrir rede nem banco ("pulado: sem credencial do provedor") e nenhum deploy depende dele. Isto muda a regra "build sem
//      rede" SÓ neste ponto, por decisão registrada na pergunta 4 da pesquisa; o dono pode preferir gerar os vetores em
//      desenvolvimento e versioná-los (a pergunta está no SUMMARY do plano 04-25). O passo é idempotente, retomável e tem teto de
//      neurons por execução. Com token, `ASSISTENTE_MOTORES` precisa existir no ambiente do build (o endereço do provedor);
//      sem ele o passo sai 1 e o build para: configuração pela metade não passa em silêncio;
//   9. Aprovação do Assistente (plano 04-25, ASST-13): `scripts/assistente/carregar-aprovacao.ts` registra o atestado público
//      `data/assistente-aprovacao.json` (só hashes e contagens) pela função do banco que só o papel de carga executa. Arquivo
//      ausente é normal (ainda não houve portão: sai 0, sem conectar). Atestado inválido sai 1: este passo NÃO tolera nada;
//   10. Admin inicial (ADMIN_EMAIL_INICIAL), sem enviar e-mail.
// Qualquer falha sai diferente de 0 e o build para: a produção segue na versão anterior. As únicas exceções são o código 3 dos passos
// do Acervo, das fichas por IA, dos Temas e do Mapa (alvo ausente, Fonte editada no painel ou acima do teto
// de unidades, ou conflito de carga do Mapa com revisão do Admin, e nada foi sobrescrito): vira AVISO impresso, uma
// linha por conflito, e o build segue. Conflito com a edição do painel não pode impedir a produção de receber uma correção
// de segurança; o painel mostra o conflito. E o código 3 do passo dos vetores (provedor de embeddings fora ou recusando; o que
// faltou fica para o próximo build): vira aviso, com os rótulos e as contagens que o vetorizador imprimiu.
// A tolerância não vale para nenhum outro código e para nenhum outro passo.
//
// Ensaio em Preview (plano 02-22): com VERCEL_ENV=preview e `JNF_ENSAIO_ACERVO` exatamente "1" (passado por
// `--build-env`), roda SÓ o passo do Acervo e o das fichas e Graus revisados por IA (plano 02-28), contra o banco de desenvolvimento, a partir dos mesmos
// derivados versionados. Serve para ensaiar a publicação antes do primeiro build de produção; sem a
// variável a Preview continua pulando, e em qualquer outro ambiente o ensaio nunca roda.
//
// O que este passo imprime são só rótulos e o que cada comando já imprime (nenhum imprime segredo).

export type Passo = {
  nome: string;
  script: string;
  argumentos: string[];
  /**
   * Códigos de saída que o build TOLERA neste passo, com aviso impresso, sem parar. Fora desta lista, qualquer
   * código diferente de 0 para o build. O 3 é tolerado nos passos do Acervo, das fichas por IA e do Mapa (conflito com a edição
   * do painel) e no dos vetores (provedor de embeddings fora).
   */
  codigosTolerados?: readonly number[];
  /**
   * As linhas de aviso de um código tolerado, tiradas da saída do passo. Sem isto vale `linhasDeConflito` (os passos de carga do
   * Acervo e do Mapa). Cada linha entra no log do build: só pode trazer rótulos e contagens.
   */
  linhasDoAviso?: (saida: string) => string[];
};

/** O código com que o carregador do Acervo sai quando ao menos uma Fonte foi recusada por edição no painel. */
export const CODIGO_DE_CONFLITO_COM_O_PAINEL = 3;

export const PASSO_DO_ACERVO: Passo = {
  nome: "Acervo",
  script: "scripts/acervo/carregar.ts",
  argumentos: [],
  codigosTolerados: [CODIGO_DE_CONFLITO_COM_O_PAINEL],
};

export const PASSO_DA_PUBLICACAO_IA: Passo = {
  nome: "Fichas e Graus revisados por IA",
  script: "scripts/acervo/carregar-revisadas-ia.ts",
  argumentos: [],
  codigosTolerados: [CODIGO_DE_CONFLITO_COM_O_PAINEL],
};

export const PASSO_DOS_TEMAS: Passo = {
  nome: "Temas",
  script: "scripts/temas/carregar.ts",
  argumentos: [],
  codigosTolerados: [3],
};

export const PASSO_DO_MAPA: Passo = {
  nome: "Mapa",
  script: "scripts/mapa/carregar.ts",
  argumentos: [],
  codigosTolerados: [CODIGO_DE_CONFLITO_COM_O_PAINEL],
};

/** O código com que o vetorizador sai quando o provedor de embeddings está fora, recusando ou sem cota (plano 04-19). */
export const CODIGO_DO_PROVEDOR_FORA = 3;

export const AVISO_DO_PROVEDOR_FORA =
  "o provedor de embeddings está fora ou recusando; os vetores que faltam ficam para o próximo build";
const PREFIXO_DO_RELATORIO_DOS_VETORES = "vetorizar: ";
const MAXIMO_DA_LINHA_DO_AVISO = 300;

/** Aviso do passo dos vetores: a frase fixa e, se houver, o resumo (rótulos e contagens) que o vetorizador imprimiu. */
export function linhasDoAvisoDosVetores(saida: string): string[] {
  const resumo = saida
    .split("\n")
    .map((linha) => linha.trim())
    .filter((linha) => linha.startsWith(PREFIXO_DO_RELATORIO_DOS_VETORES))
    .map((linha) => linha.slice(0, MAXIMO_DA_LINHA_DO_AVISO));
  return [AVISO_DO_PROVEDOR_FORA, ...resumo];
}

export const PASSO_DAS_VETORES: Passo = {
  nome: "Vetores do Acervo",
  script: "scripts/assistente/vetorizar.ts",
  argumentos: [],
  codigosTolerados: [CODIGO_DO_PROVEDOR_FORA],
  linhasDoAviso: linhasDoAvisoDosVetores,
};

/** Sem tolerância nenhuma: atestado inválido ou banco que recusa para o build. */
export const PASSO_DA_APROVACAO: Passo = {
  nome: "Aprovação do Assistente",
  script: "scripts/assistente/carregar-aprovacao.ts",
  argumentos: [],
};

export const PASSOS: readonly Passo[] = [
  { nome: "migrações", script: "scripts/db/migrar.ts", argumentos: ["--ambiente", "producao"] },
  { nome: "Bíblia", script: "scripts/ingest/biblia-livre.ts", argumentos: [] },
  { nome: "conteúdo", script: "scripts/content/carregar.ts", argumentos: [] },
  PASSO_DO_ACERVO,
  PASSO_DA_PUBLICACAO_IA,
  PASSO_DOS_TEMAS,
  PASSO_DO_MAPA,
  PASSO_DAS_VETORES,
  PASSO_DA_APROVACAO,
  { nome: "Admin inicial", script: "scripts/admin/semear-admin.ts", argumentos: [] },
];

export type Decisao = {
  /** Se este build roda algum passo. Falso: nenhuma credencial é lida e nenhuma conexão é aberta. */
  rodar: boolean;
  /** Os passos que este build roda, na ordem. */
  passos: readonly Passo[];
  mensagem: string;
  /** Modo de ensaio: em Preview, roda SÓ o passo do Acervo contra o banco de desenvolvimento. */
  ensaio: boolean;
};

// Só a string exata "production" liga o passo: variável ausente, vazia ou com outro valor pula.
const pulado = (vercelEnv: string | undefined): string =>
  `passo de produção: pulado (VERCEL_ENV=${vercelEnv === undefined || vercelEnv === "" ? "indefinido" : vercelEnv})`;

/**
 * Decide o que este build roda. Em produção, todos os passos. Em Preview, nada — salvo o ensaio, que exige a
 * variável `JNF_ENSAIO_ACERVO` com o valor EXATO "1": qualquer outro valor (vazio, "true", "01", espaço a mais) pula.
 */
export function decidirPasso(
  vercelEnv: string | undefined,
  ensaioAcervo: string | undefined = undefined,
): Decisao {
  if (vercelEnv === "production")
    return { rodar: true, passos: PASSOS, mensagem: "passo de produção: rodando", ensaio: false };
  if (vercelEnv === "preview" && ensaioAcervo === "1")
    return {
      rodar: true,
      passos: [PASSO_DO_ACERVO, PASSO_DA_PUBLICACAO_IA],
      mensagem: "passo de ensaio do Acervo: rodando",
      ensaio: true,
    };
  return { rodar: false, passos: [], mensagem: pulado(vercelEnv), ensaio: false };
}

/**
 * As linhas de recusa do carregador do Acervo, uma por Fonte recusada: `conflito: ` (editada no painel) e `recusada: `
 * (acima do teto de unidades por Fonte). Nos dois casos nada foi escrito na Fonte e o carregador sai com 3.
 */
export function linhasDeConflito(saida: string): string[] {
  return saida
    .split("\n")
    .map((linha) => linha.trim())
    .filter((linha) => linha.startsWith("conflito: ") || linha.startsWith("recusada: "));
}

/** O que o build faz com o código de saída de um passo: segue, segue com aviso (código tolerado) ou para. */
export type DecisaoDoCodigo = { seguir: boolean; avisos: string[] };

export function decidirSobreOCodigo(
  passo: Passo,
  codigo: number | null,
  saida: string,
): DecisaoDoCodigo {
  if (codigo === 0) return { seguir: true, avisos: [] };
  if (codigo !== null && (passo.codigosTolerados ?? []).includes(codigo)) {
    // O aviso é a linha do carregador, uma por conflito: lista a Fonte e os campos em conflito. Se o passo saiu
    // com o código tolerado sem nenhuma linha de conflito, o aviso diz isso, em vez de fingir que não houve nada.
    const conflitos = (passo.linhasDoAviso ?? linhasDeConflito)(saida);
    return {
      seguir: true,
      avisos:
        conflitos.length > 0
          ? conflitos
          : [`${passo.nome} saiu com o código ${codigo} sem nenhuma linha de conflito na saída`],
    };
  }
  return { seguir: false, avisos: [] };
}

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));

// A saída de um passo que tolera código é guardada até ele acabar (é dela que sai o aviso): 64 MiB bastam para
// qualquer passo, e passar disso para o build em vez de perder o aviso.
const MAXIMO_DE_SAIDA = 64 * 1024 * 1024;

/** O que um passo devolveu ao build: o código de saída, a saída capturada (só dos passos que toleram código) e se nem rodou. */
export type ResultadoDoPasso = { status: number | null; stdout?: string; naoRodou?: boolean };

/** Onde o build escreve: o console, ou um registro em teste. */
export type SaidaDoBuild = {
  log: (linha: string) => void;
  erro: (linha: string) => void;
  /** A saída capturada de um passo entra no log inteira, como entraria ao vivo. */
  escrever: (texto: string) => void;
};

const SAIDA_DO_CONSOLE: SaidaDoBuild = {
  log: (linha) => console.log(linha),
  erro: (linha) => console.error(linha),
  escrever: (texto) => {
    process.stdout.write(texto);
  },
};

/**
 * Roda os passos da decisão, na ordem, até um falhar. `rodar` executa UM passo (em produção, um processo filho) e devolve o código.
 * Devolve o código de saída do build: 0 se todos seguiram, 1 no primeiro passo que falhou ou não rodou (os seguintes NÃO rodam).
 */
export function executarPassos(
  decisao: Decisao,
  rodar: (passo: Passo, capturar: boolean) => ResultadoDoPasso,
  saida: SaidaDoBuild = SAIDA_DO_CONSOLE,
): number {
  const rotulo = decisao.ensaio ? "ensaio do Acervo" : "produção";
  for (const passo of decisao.passos) {
    // Só o passo que tolera algum código precisa da SAÍDA do filho: é dela que sai o aviso. Os demais seguem
    // ao vivo, como sempre.
    const tolera = (passo.codigosTolerados?.length ?? 0) > 0;
    if (!decisao.ensaio) saida.log(`passo de produção: ${passo.nome}`);
    const resultado = rodar(passo, tolera);
    if (tolera) saida.escrever(resultado.stdout ?? "");
    if (resultado.naoRodou) {
      saida.erro(`passo de ${rotulo}: ${passo.nome} não rodou até o fim; o build para`);
      return 1;
    }
    const sobre = decidirSobreOCodigo(
      passo,
      resultado.status,
      typeof resultado.stdout === "string" ? resultado.stdout : "",
    );
    for (const aviso of sobre.avisos)
      saida.log(`passo de ${rotulo}: ${passo.nome}: aviso: ${aviso}`);
    if (!sobre.seguir) {
      saida.erro(`passo de ${rotulo}: ${passo.nome} falhou; o build para`);
      return 1;
    }
  }
  saida.log(`passo de ${rotulo}: concluído`);
  return 0;
}

function rodarComoProcesso(passo: Passo, capturar: boolean): ResultadoDoPasso {
  const resultado = spawnSync(
    process.execPath,
    ["--import", "tsx", passo.script, ...passo.argumentos],
    capturar
      ? {
          cwd: RAIZ,
          env: process.env,
          stdio: ["inherit", "pipe", "inherit"],
          encoding: "utf8",
          maxBuffer: MAXIMO_DE_SAIDA,
        }
      : { cwd: RAIZ, env: process.env, stdio: "inherit" },
  );
  return {
    status: resultado.status,
    stdout: typeof resultado.stdout === "string" ? resultado.stdout : undefined,
    naoRodou: resultado.error !== undefined,
  };
}

function principal(): number {
  const decisao = decidirPasso(process.env.VERCEL_ENV, process.env.JNF_ENSAIO_ACERVO);
  console.log(decisao.mensagem);
  if (!decisao.rodar) return 0;
  return executarPassos(decisao, rodarComoProcesso);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(principal());
}
