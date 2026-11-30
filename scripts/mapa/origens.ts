// Registro das ORIGENS do Mapa (`data/mapa-origens/<id>.yaml`, FUND-03, D-07): um arquivo por conjunto, com
// a URL fixada, a versão, o teto de bytes, a licença LIDA NA ORIGEM (trecho literal) e o sha256 do bruto
// (nulo até a primeira leitura; `mapa:baixar --fixar` é o único modo que o grava). Só `node:fs`, `yaml` e
// `zod`: nenhuma rede, para que o carregador (plano 16) também possa ler o registro antes de abrir conexão.
// O erro nomeia o campo e a regra, nunca carrega o arquivo inteiro.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as lerYaml } from "yaml";
import { z } from "zod";

export class ErroOrigem extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroOrigem";
  }
}

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PASTA_ORIGENS = path.join(RAIZ, "data", "mapa-origens");
export const PASTA_BRUTO = path.join(RAIZ, "data", "raw", "mapa");

/** Teto padrão do arquivo bruto (o maior bruto da fase é `verses.json` do Theographic, com 37 MB). */
export const TETO_BRUTO_PADRAO_BYTES = 64 * 1024 * 1024;

const idDeOrigem = z
  .string()
  .regex(/^[a-z0-9-]+$/, "id deve usar só letras minúsculas, números e hífen");
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "sha256 em hexadecimal minúsculo");
// Nome de arquivo: nunca separador de caminho, nunca ponto inicial (nada de `..`).
const nomeDeArquivo = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "nome de arquivo inválido");
const https = z.string().regex(/^https:\/\/\S+$/, "deve começar por https://");
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "data no formato AAAA-MM-DD");
// A versão fixa o conjunto: commit do repositório de origem (hex de 7 a 40) ou data da versão baixada.
const versao = z
  .string()
  .regex(
    /^[0-9a-f]{7,40}$|^\d{4}-\d{2}-\d{2}$/,
    "versao deve ser um commit (hex de 7 a 40) ou uma data AAAA-MM-DD",
  );

export const esquemaArquivoMapa = z.strictObject({
  nome: nomeDeArquivo,
  url: https,
  /** Nulo antes da primeira leitura; gravado só por `mapa:baixar --fixar`, nunca trocado depois. */
  sha256: z.union([sha256Hex, z.null()]),
  limite_bytes: z.number().int().min(1).max(TETO_BRUTO_PADRAO_BYTES),
  /** Quando o bruto é um zip: a única entrada que o conjunto usa (lida com teto por `zip-seguro.ts`). */
  zip_entrada: z
    .string()
    .min(1)
    .refine(
      (s) => !s.includes("..") && !s.startsWith("/") && !s.startsWith("\\"),
      "zip_entrada não pode conter .. nem ser absoluta",
    )
    .optional(),
});

/** Crédito a montante (D-07/ACER-12): origem que alimenta campos CARREGADOS do conjunto, lida na bibliografia da origem. */
export const esquemaCreditoMontante = z.strictObject({
  nome: z.string().min(1),
  /** Preenchida só quando a licença da origem a montante foi lida; ausência não é silêncio, é "não lida". */
  licenca: z.string().min(1).optional(),
});

// Chave de contagem esperada: minúsculas, números e sublinhado (ex.: `ligacoes_versiculo_pessoa`).
const chaveDeEsperado = z.string().regex(/^[a-z0-9_]+$/, "chave de esperado em minúsculas com _");

export const esquemaOrigemMapa = z
  .strictObject({
    id: idDeOrigem,
    nome: z.string().min(1),
    versao,
    arquivos: z.array(esquemaArquivoMapa).min(1),
    /** A licença é lida na origem e registrada com o trecho literal (D-07): sem trecho, o conjunto não entra. */
    licenca: z.strictObject({
      nome: z.string().min(1),
      url: https,
      trecho_lido: z.string().min(1),
      lida_em: data,
    }),
    /**
     * Corte de derivação do conjunto (ex.: o recorte dos evangelhos do OpenBible, D-09): escrito no YAML
     * antes da carga, lido pelo derivador — nunca fixo no código. Opcional: só o conjunto que o tem declara.
     */
    corte: z
      .strictObject({
        voto_minimo: z.number().int().min(1),
        max_por_passagem: z.number().int().min(1),
      })
      .optional(),
    /**
     * Contagens esperadas do conjunto na versão fixada (MAPA-11/FUND-03): chaves e valores definidos pelo
     * conjunto no YAML ANTES da derivação; o derivador confere a sua forma fechada e reprova ao divergir
     * (plano 03-09). Opcional: só o conjunto que o declara confere.
     */
    esperado: z.record(chaveDeEsperado, z.number().int().min(0)).optional(),
    /**
     * Origens que alimentam os campos carregados (T-03-17, crédito a montante), lidas na bibliografia da
     * origem no commit fixado; alimentam o crédito do conjunto (plano 15).
     */
    creditos_a_montante: z.array(esquemaCreditoMontante).optional(),
  })
  .superRefine((o, ctx) => {
    const nomes = new Set<string>();
    for (const [i, arquivo] of o.arquivos.entries()) {
      if (nomes.has(arquivo.nome))
        ctx.addIssue({
          code: "custom",
          path: ["arquivos", i, "nome"],
          message: "nome de arquivo repetido",
        });
      nomes.add(arquivo.nome);
    }
  });

export type OrigemMapa = z.infer<typeof esquemaOrigemMapa>;
export type ArquivoMapa = OrigemMapa["arquivos"][number];

function descrever(erro: z.ZodError): string {
  return erro.issues
    .slice(0, 6)
    .map((i) => `${i.path.map(String).join(".") || "(raiz)"}: ${i.message}`)
    .join("; ");
}

function interpretar(caminho: string): OrigemMapa {
  let bruto: unknown;
  try {
    bruto = lerYaml(readFileSync(caminho, "utf8"));
  } catch {
    throw new ErroOrigem(`registro de origem ilegível: ${path.basename(caminho)}`);
  }
  const r = esquemaOrigemMapa.safeParse(bruto);
  if (!r.success)
    throw new ErroOrigem(`registro de origem fora do contrato: ${descrever(r.error)}`);
  return r.data;
}

export function caminhoDaOrigem(id: string, pasta: string = PASTA_ORIGENS): string {
  return path.join(pasta, `${id}.yaml`);
}

/** O bruto fica em `data/raw/mapa/<id>/<nome>` (git-ignorado). */
export function caminhoDoBruto(pastaBruto: string, id: string, nome: string): string {
  return path.join(pastaBruto, id, nome);
}

/** Lê UMA origem, pelo id (nome do arquivo). O `id` dentro do YAML tem de bater com o nome do arquivo. */
export function lerOrigem(id: string, pasta: string = PASTA_ORIGENS): OrigemMapa {
  if (!/^[a-z0-9-]+$/.test(id)) throw new ErroOrigem(`id de origem inválido: ${id}`);
  const caminho = caminhoDaOrigem(id, pasta);
  if (!existsSync(caminho)) throw new ErroOrigem(`origem ${id} fora do registro`);
  const origem = interpretar(caminho);
  if (origem.id !== id)
    throw new ErroOrigem(`o id dentro do arquivo (${origem.id}) difere do nome do arquivo (${id})`);
  return origem;
}

/** Lê TODAS as origens da pasta, uma por arquivo `.yaml`. Pasta ausente reprova: o registro é obrigatório. */
export function lerOrigens(pasta: string = PASTA_ORIGENS): Record<string, OrigemMapa> {
  if (!existsSync(pasta))
    throw new ErroOrigem("pasta de origens do Mapa ausente (data/mapa-origens)");
  const origens: Record<string, OrigemMapa> = {};
  for (const nome of readdirSync(pasta)
    .filter((n) => n.endsWith(".yaml"))
    .sort()) {
    const id = nome.slice(0, -".yaml".length);
    const origem = interpretar(path.join(pasta, nome));
    if (origem.id !== id)
      throw new ErroOrigem(`o id dentro de ${nome} (${origem.id}) difere do nome do arquivo`);
    origens[id] = origem;
  }
  return origens;
}

const reItem = /^(\s*)-\s*(.*)$/;
const reCampoComRecuo = /^(\s+)([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/;
const reCampo = /^()([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/;
const reSha = /^(\s*sha256\s*:\s*)([^#]*?)(\s*#.*)?$/;

/** O valor de um campo sem o comentário da linha: `null # nota` vale `null`. */
const valorSemComentario = (bruto: string) => {
  const m = /^([^#]*?)(\s*#.*)?$/.exec(bruto);
  return (m?.[1] ?? bruto).trim();
};

/**
 * Grava o sha256 de arquivos da origem no YAML, no lugar do `null`, SEM mexer em mais nada do arquivo (os
 * comentários da linha incluídos: o que muda é só o valor). Recusa trocar um hash já gravado. Depois de
 * gravar, relê o registro pelo contrato: se a edição quebrou alguma coisa, o erro sobe antes de alguém
 * acreditar no arquivo.
 */
export function fixarSha256(
  id: string,
  fixacoes: readonly { nome: string; sha256: string }[],
  pasta: string = PASTA_ORIGENS,
): void {
  if (fixacoes.length === 0) return;
  const caminho = caminhoDaOrigem(id, pasta);
  if (!existsSync(caminho)) throw new ErroOrigem(`origem ${id} fora do registro`);
  const linhas = readFileSync(caminho, "utf8").split("\n");
  const pendentes = new Map(fixacoes.map((f) => [f.nome, f.sha256] as const));

  let emArquivos = false;
  let recuoDoItem: number | null = null;
  let nomeDoItem: string | null = null;
  let linhaDoSha: number | null = null;
  let valorDoSha: string | null = null;

  const fecharItem = () => {
    if (nomeDoItem === null) return;
    const sha = pendentes.get(nomeDoItem);
    if (sha !== undefined) {
      if (linhaDoSha === null) {
        throw new ErroOrigem(
          `${id}/${nomeDoItem}: campo sha256 ausente no registro (escreva "sha256: null" antes de fixar)`,
        );
      }
      const linha = linhas[linhaDoSha] ?? "";
      const m = reSha.exec(linha);
      if (!m) throw new ErroOrigem(`${id}/${nomeDoItem}: linha do sha256 ilegível`);
      const valor = (valorDoSha ?? "").trim();
      if (valor === sha) {
        // já é o hash: nada a fazer
      } else if (valor !== "null" && valor !== "~" && valor !== "") {
        throw new ErroOrigem(
          `${id}/${nomeDoItem}: sha256 já gravado (${valor}); --fixar não troca o que já está fixado`,
        );
      } else {
        linhas[linhaDoSha] = `${m[1]}${sha}${m[3] ?? ""}`;
      }
      pendentes.delete(nomeDoItem);
    }
    nomeDoItem = null;
    linhaDoSha = null;
    valorDoSha = null;
  };

  const aplicarCampo = (i: number, nome: string, valorBruto: string) => {
    const valor = valorSemComentario(valorBruto);
    if (nome === "nome") nomeDoItem = valor;
    if (nome === "sha256") {
      linhaDoSha = i;
      valorDoSha = valor;
    }
  };

  for (const [i, linha] of linhas.entries()) {
    if (emArquivos) {
      const item = reItem.exec(linha);
      if (item) {
        fecharItem();
        recuoDoItem = (item[1] ?? "").length;
        const resto = item[2] ?? "";
        const m = reCampo.exec(resto);
        if (m) aplicarCampo(i, m[2] ?? "", m[3] ?? "");
        continue;
      }
      const campo = reCampoComRecuo.exec(linha);
      if (campo) {
        const recuo = (campo[1] ?? "").length;
        if (recuoDoItem !== null && recuo <= recuoDoItem) {
          // recuou para fora do item (ex.: campo de outro nível): a lista acabou
          fecharItem();
          emArquivos = false;
          continue;
        }
        aplicarCampo(i, campo[2] ?? "", campo[3] ?? "");
        continue;
      }
      const limpo = linha.trim();
      if (limpo === "" || limpo.startsWith("#")) continue; // comentário ou linha vazia: neutros
      fecharItem();
      emArquivos = false; // campo no nível da origem (licenca:, etc.)
      continue;
    }
    if (/^arquivos:\s*(#.*)?$/.test(linha)) emArquivos = true;
  }
  fecharItem();

  if (pendentes.size > 0)
    throw new ErroOrigem(
      `origem ${id}: arquivo(s) fora do registro: ${[...pendentes.keys()].join(", ")}`,
    );
  writeFileSync(caminho, linhas.join("\n"));
  const origem = lerOrigem(id, pasta);
  for (const f of fixacoes) {
    const gravado = origem.arquivos.find((a) => a.nome === f.nome);
    if (!gravado || gravado.sha256 !== f.sha256)
      throw new ErroOrigem(`origem ${id}: a gravação do sha256 de ${f.nome} não conferiu`);
  }
}
