// `pnpm mapa:baixar [--fixar] <id>…` — baixador das origens do Mapa. Código de DESENVOLVEDOR: roda só na
// máquina de quem desenvolve. Baixa SÓ da URL fixada em `data/mapa-origens/<id>.yaml` e o arquivo baixado é
// dado NÃO CONFIÁVEL: o sha256 é conferido contra o registrado ANTES de gravar em disco e antes de qualquer
// interpretação; o que chega diferente é `ErroChecksum`, nunca atualização. `--fixar` é o único modo que grava
// o sha256 no YAML (primeira leitura; recusa trocar um que já esteja gravado). O bruto fica em
// `data/raw/mapa/<id>/<nome>` (git-ignorado). Saída só com id, nome do arquivo, bytes e sha256. Sem SDK novo:
// `fetch` nativo com teto no cabeçalho e no fluxo, sem seguir redirecionamento.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { buscarArquivo, ErroChecksum, type Obter } from "../ingest/fontes";
import {
  caminhoDoBruto,
  ErroOrigem,
  fixarSha256,
  lerOrigem,
  type OrigemMapa,
  PASTA_BRUTO,
  PASTA_ORIGENS,
} from "./origens";

export { ErroChecksum };

/** Download com teto de tamanho (cabeçalho e fluxo) e sem seguir redirecionamento. `buscar` injetável para teste. */
export function obterComTeto(limite: number, buscar: typeof fetch = fetch): Obter {
  return async (url) => {
    const resposta = await buscar(url, { redirect: "error" });
    if (!resposta.ok) throw new ErroOrigem(`falha ao baixar ${url}: HTTP ${resposta.status}`);
    const anunciado = Number(resposta.headers.get("content-length") ?? "0");
    if (anunciado > limite)
      throw new ErroOrigem(`arquivo acima do teto de ${limite} bytes: ${url}`);
    if (!resposta.body) throw new ErroOrigem(`resposta sem corpo: ${url}`);
    const partes: Uint8Array[] = [];
    let total = 0;
    const leitor = resposta.body.getReader();
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      if (total > limite) {
        await leitor.cancel();
        throw new ErroOrigem(`arquivo acima do teto de ${limite} bytes: ${url}`);
      }
      partes.push(value);
    }
    return new Uint8Array(Buffer.concat(partes));
  };
}

export type ResultadoBaixaMapa = { nome: string; sha256: string; bytes: number; fixado: boolean };

export type OpcoesBaixar = {
  fixar: boolean;
  pastaOrigens?: string;
  pastaBruto?: string;
  obter?: Obter;
};

/**
 * Baixa todos os arquivos de uma origem registrada. Sem `fixar`, cada arquivo precisa já ter sha256 no
 * registro e o hash tem de bater (nada é gravado quando não bate). Com `fixar`, o arquivo ainda sem sha256
 * entra com o hash lido — gravado no YAML no fim, só depois de tudo baixar e conferir; o já presente tem de
 * bater (nunca é trocado).
 */
export async function baixarOrigem(
  id: string,
  opcoes: OpcoesBaixar,
): Promise<{ origem: OrigemMapa; resultados: ResultadoBaixaMapa[] }> {
  const origem = lerOrigem(id, opcoes.pastaOrigens ?? PASTA_ORIGENS);
  const pastaBruto = opcoes.pastaBruto ?? PASTA_BRUTO;
  const resultados: ResultadoBaixaMapa[] = [];
  const fixacoes: { nome: string; sha256: string }[] = [];

  for (const arquivo of origem.arquivos) {
    const destino = caminhoDoBruto(pastaBruto, id, arquivo.nome);
    if (!arquivo.sha256 && !opcoes.fixar)
      throw new ErroOrigem(
        `${id}/${arquivo.nome}: sem sha256 no registro (rode mapa:baixar --fixar)`,
      );
    // O teto vale também para o cache em disco: quem injeta `obter` sem teto é pego aqui.
    const obter = opcoes.obter ?? obterComTeto(arquivo.limite_bytes);
    const r = await buscarArquivo(arquivo.url, destino, arquivo.sha256 ?? undefined, obter);
    if (r.conteudo.byteLength > arquivo.limite_bytes)
      throw new ErroOrigem(
        `${id}/${arquivo.nome}: acima do limite_bytes (limite ${arquivo.limite_bytes}, medido ${r.conteudo.byteLength})`,
      );
    if (!arquivo.sha256) fixacoes.push({ nome: arquivo.nome, sha256: r.sha256 });
    resultados.push({
      nome: arquivo.nome,
      sha256: r.sha256,
      bytes: r.conteudo.byteLength,
      fixado: !arquivo.sha256,
    });
  }
  if (fixacoes.length > 0 && opcoes.fixar)
    fixarSha256(id, fixacoes, opcoes.pastaOrigens ?? PASTA_ORIGENS);
  return { origem, resultados };
}

async function principal(argv: string[]): Promise<number> {
  const fixar = argv.includes("--fixar");
  const ids = argv.filter((a) => !a.startsWith("--"));
  if (ids.length === 0) {
    console.error("uso: pnpm mapa:baixar [--fixar] <id>…");
    return 2;
  }
  let codigo = 0;
  for (const id of ids) {
    try {
      const r = await baixarOrigem(id, { fixar });
      for (const x of r.resultados)
        console.log(
          `${x.fixado ? "FIXADO" : "OK"} ${id} ${x.nome} bytes=${x.bytes} sha256=${x.sha256}`,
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
      console.error(`mapa:baixar falhou: ${(erro as Error).message}`);
      process.exit(1);
    },
  );
}
