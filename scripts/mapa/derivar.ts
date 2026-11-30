// `pnpm mapa:derivar <id>…` — despachante de derivação do Mapa (FUND-03, T-03-14). Carrega
// `scripts/mapa/derivar-<id>.ts` e entrega a ele SÓ bruto já conferido: o sha256 de cada bruto é lido do disco
// e comparado com o registrado na origem ANTES de qualquer interpretação, e origem sem sha256 fixado é recusa
// (o que trava a versão do conjunto é o hash, nunca a promessa da origem). O derivador devolve os arquivos do
// conjunto, cada um com o bruto de onde veio; o despachante confere o caminho, o orçamento por arquivo e o
// bruto_sha256 contra o registro, grava em `data/mapa-derivados/` ou `data/mapa-ia/` e trava o lock do alvo
// (sha256, bytes, orçamento, geração monótona). Código de DESENVOLVEDOR: roda na máquina de quem desenvolve.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ErroChecksum, sha256 } from "../ingest/fontes";
import { ALVOS, type AlvoLock, type ResultadoTravar, travar } from "./lock";
import { caminhoDoBruto, ErroOrigem, lerOrigem, PASTA_BRUTO, PASTA_ORIGENS } from "./origens";

/** O que o despachante entrega ao derivador: bruto lido do cache e conferido contra o registro. */
export type BrutoVerificado = { nome: string; sha256: string; conteudo: Uint8Array };

/**
 * Um arquivo produzido pelo derivador: caminho relativo à PASTA do alvo (ex.: `openbible.json`), conteúdo
 * texto e o sha256 do BRUTO de onde veio (proveniência registrada no lock).
 */
export type ArquivoDerivado = { caminho: string; conteudo: string; bruto_sha256: string };

export type ResultadoDoDerivador = { alvo: AlvoLock; arquivos: ArquivoDerivado[] };

/** Contrato de cada `scripts/mapa/derivar-<id>.ts`: exporta `derivarDoConjunto`. */
export type Derivador = (brutos: readonly BrutoVerificado[]) => ResultadoDoDerivador;

export type OpcoesDerivar = {
  pastaOrigens?: string;
  pastaBruto?: string;
  pastaDerivados?: string;
  caminhoLockDerivados?: string;
  pastaIa?: string;
  caminhoLockIa?: string;
  /** Injeto o carregador do derivador nos testes (sem criar arquivo em scripts/mapa). */
  carregarDerivador?: (id: string) => Promise<Derivador>;
};

export type ResultadoDerivar = {
  id: string;
  alvo: AlvoLock;
  arquivos: { caminho: string; bytes: number; sha256: string }[];
  travado: ResultadoTravar;
};

async function carregarDerivadorPadrao(id: string): Promise<Derivador> {
  const caminho = path.join(path.dirname(fileURLToPath(import.meta.url)), `derivar-${id}.ts`);
  if (!existsSync(caminho))
    throw new ErroOrigem(`nenhum derivador para ${id}: scripts/mapa/derivar-${id}.ts não existe`);
  const modulo = (await import(pathToFileURL(caminho).href)) as { derivarDoConjunto?: unknown };
  if (typeof modulo.derivarDoConjunto !== "function")
    throw new ErroOrigem(`scripts/mapa/derivar-${id}.ts não exporta derivarDoConjunto`);
  return modulo.derivarDoConjunto as Derivador;
}

export async function derivarConjunto(
  id: string,
  opcoes: OpcoesDerivar = {},
): Promise<ResultadoDerivar> {
  const origem = lerOrigem(id, opcoes.pastaOrigens ?? PASTA_ORIGENS);
  const pastaBruto = opcoes.pastaBruto ?? PASTA_BRUTO;

  // Primeiro o bruto, todo conferido; o derivador só entra depois disso.
  const brutos: BrutoVerificado[] = [];
  const shasRegistrados = new Set<string>();
  for (const arquivo of origem.arquivos) {
    if (arquivo.sha256) shasRegistrados.add(arquivo.sha256);
    const caminho = caminhoDoBruto(pastaBruto, id, arquivo.nome);
    if (!existsSync(caminho))
      throw new ErroOrigem(
        `${id}/${arquivo.nome}: bruto ausente em cache (rode mapa:baixar ${id})`,
      );
    if (!arquivo.sha256)
      throw new ErroOrigem(
        `${id}/${arquivo.nome}: sem sha256 no registro (rode mapa:baixar --fixar)`,
      );
    const conteudo = new Uint8Array(readFileSync(caminho));
    const obtido = sha256(conteudo);
    if (obtido !== arquivo.sha256)
      throw new ErroChecksum(`${id}/${arquivo.nome}`, arquivo.sha256, obtido);
    if (conteudo.byteLength > arquivo.limite_bytes)
      throw new ErroOrigem(
        `${id}/${arquivo.nome}: bruto acima do limite_bytes (limite ${arquivo.limite_bytes}, medido ${conteudo.byteLength})`,
      );
    brutos.push({ nome: arquivo.nome, sha256: obtido, conteudo });
  }

  const derivador = await (opcoes.carregarDerivador ?? carregarDerivadorPadrao)(id);
  const resultado = derivador(brutos);
  const config = ALVOS[resultado.alvo];
  const pasta =
    resultado.alvo === "derivados"
      ? (opcoes.pastaDerivados ?? config.pasta)
      : (opcoes.pastaIa ?? config.pasta);
  const caminhoLock =
    resultado.alvo === "derivados"
      ? (opcoes.caminhoLockDerivados ?? config.caminhoLock)
      : (opcoes.caminhoLockIa ?? config.caminhoLock);

  const metadados: Record<string, { origem_id: string; bruto_sha256: string }> = {};
  const arquivos: { caminho: string; bytes: number; sha256: string }[] = [];
  for (const arquivo of resultado.arquivos) {
    // O caminho é dado do derivador (não confiável): forma fechada, sem .. nem absolutos.
    if (!/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*\.[a-z0-9]+$/.test(arquivo.caminho))
      throw new ErroOrigem(`derivador de ${id}: caminho de derivado recusado: ${arquivo.caminho}`);
    if (!shasRegistrados.has(arquivo.bruto_sha256))
      throw new ErroOrigem(
        `derivador de ${id}: bruto_sha256 ${arquivo.bruto_sha256} fora do registro do conjunto`,
      );
    const bytes = Buffer.byteLength(arquivo.conteudo, "utf8");
    if (bytes > config.orcamentoArquivoBytes)
      throw new ErroOrigem(
        `derivado ${arquivo.caminho}: acima de orcamento_arquivo_bytes (limite ${config.orcamentoArquivoBytes}, medido ${bytes})`,
      );
    const destino = path.join(pasta, arquivo.caminho);
    mkdirSync(path.dirname(destino), { recursive: true });
    writeFileSync(destino, arquivo.conteudo);
    metadados[`${config.prefixo}/${arquivo.caminho}`] = {
      origem_id: id,
      bruto_sha256: arquivo.bruto_sha256,
    };
    arquivos.push({
      caminho: arquivo.caminho,
      bytes,
      sha256: sha256(new TextEncoder().encode(arquivo.conteudo)),
    });
  }
  const travado = travar(resultado.alvo, { pasta, caminhoLock, metadados });
  return { id, alvo: resultado.alvo, arquivos, travado };
}

async function principal(argv: string[]): Promise<number> {
  const ids = argv.filter((a) => !a.startsWith("--"));
  if (ids.length === 0) {
    console.error("uso: pnpm mapa:derivar <id>…");
    return 2;
  }
  let codigo = 0;
  for (const id of ids) {
    try {
      const r = await derivarConjunto(id);
      for (const x of r.arquivos)
        console.log(`DERIVADO ${r.id} ${x.caminho} bytes=${x.bytes} sha256=${x.sha256}`);
      console.log(
        `TRAVADO ${r.alvo} geracao=${r.travado.geracao}${r.travado.mudou ? "" : " (inalterado)"}`,
      );
    } catch (erro) {
      console.error(`REPROVADO ${id}: ${(erro as Error).message}`);
      codigo = 1;
    }
  }
  return codigo;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  principal(process.argv.slice(2)).then(
    (codigo) => process.exit(codigo),
    (erro) => {
      console.error(`mapa:derivar falhou: ${(erro as Error).message}`);
      process.exit(1);
    },
  );
}
