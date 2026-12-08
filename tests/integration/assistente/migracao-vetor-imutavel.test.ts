import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { bootstrapPapeis } from "../../../scripts/db/bootstrap-papeis";
import { executarMigracoes } from "../../../scripts/db/migrar";
import { urlDoPapel } from "../../../src/db/url";
import {
  type BancoDeExecucao,
  criarBancoDeExecucao,
  removerBancoDeExecucao,
} from "../../support/banco-local";
import { comTravaDePapeis } from "../../support/trava-de-papeis";

// Migração aplicada é IMUTÁVEL (correção pós-Codex 2 do plano 04-15). O commit 73c9baa editou a 0047 no lugar para acrescentar o filtro de vetor
// obsoleto em `acervo.recuperar_vetor`; um banco que já tinha aplicado a 0047 original passou a ter checksum diferente e `scripts/db/migrar.ts`
// interrompia o build antes das migrações novas. O filtro mora agora na 0054 (`create or replace`), e a 0047 voltou a ser byte a byte a original.
//
// Este arquivo prova isso por execução, em banco descartável local (não roda no Neon):
//   1. a 0047 de `db/migrations` tem o checksum da original (fixture congelada em tests/fixtures/migracoes) — editá-la de novo reprova aqui;
//   2. um banco que aplicou a 0047 ORIGINAL (com a função SEM filtro, que devolve vetor obsoleto: o controle do defeito) recebe as demais
//      migrações pelo executor SEM erro de checksum, aplica só a 0054, e a função passa a não devolver vetor obsoleto;
//   3. com a 0047 editada, o executor reprova com "Checksum diferente" sobre esse mesmo banco (o mutante do item 1, pelo caminho real).
// Papéis são globais ao cluster: o bootstrap roda sob a trava de papéis. Todo valor sintético.

const emNeon = () => inject("alvoBanco") === "neon";
const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PASTA_REAL = path.join(RAIZ, "db", "migrations");
const ORIGINAL_0047 = path.join(
  RAIZ,
  "tests",
  "fixtures",
  "migracoes",
  "0047_acervo_assistente_vetor.original.sql",
);
const NOME_0047 = "0047_acervo_assistente_vetor.sql";
const NOME_0054 = "0054_acervo_assistente_vetor_obsoleto.sql";
const SHA_0047_ORIGINAL = "298fa61b7699091aa36d2005d9e059e4df49610404efcca31867c0412eae0431";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const vet = (componentes: Record<number, number>): string => {
  const v = Array<number>(1024).fill(0);
  for (const [i, valor] of Object.entries(componentes)) v[Number(i)] = valor;
  return `[${v.join(",")}]`;
};

describe("a 0047 é imutável: o checksum é o da versão original", () => {
  it("db/migrations/0047 é byte a byte a original congelada, com o sha256 conhecido (editá-la de novo reprova)", () => {
    const original = readFileSync(ORIGINAL_0047);
    expect(sha256(original)).toBe(SHA_0047_ORIGINAL);
    const atual = readFileSync(path.join(PASTA_REAL, NOME_0047));
    expect(sha256(atual)).toBe(SHA_0047_ORIGINAL);
    expect(atual.equals(original)).toBe(true);
    // O filtro vive na migração nova, não na 0047.
    expect(atual.toString("utf8")).not.toMatch(/vt\.texto_sha256\s*=\s*encode/);
    expect(readFileSync(path.join(PASTA_REAL, NOME_0054), "utf8")).toMatch(
      /vt\.texto_sha256\s*=\s*encode\(pg_catalog\.sha256\(pg_catalog\.convert_to\(p\.texto, 'UTF8'\)\), 'hex'\)/,
    );
  });
});

describe.skipIf(emNeon())(
  "banco que já aplicou a 0047 original recebe a 0054 sem erro de checksum",
  () => {
    const pastas: string[] = [];
    let banco: BancoDeExecucao | undefined;

    afterAll(async () => {
      for (const p of pastas) rmSync(p, { recursive: true, force: true });
      if (banco) await removerBancoDeExecucao(banco.nome);
    });

    /** Cópia das migrações reais, menos as de número >= 0054, com a 0047 da fixture original (o "banco de antes"). */
    function pastaDeAntes(): string {
      const pasta = mkdtempSync(path.join(tmpdir(), "jnf-migracoes-antes-"));
      pastas.push(pasta);
      for (const nome of readdirSync(PASTA_REAL).filter((n) => /^\d{4}_.+\.sql$/.test(n))) {
        if (nome >= NOME_0054) continue;
        copyFileSync(path.join(PASTA_REAL, nome), path.join(pasta, nome));
      }
      copyFileSync(ORIGINAL_0047, path.join(pasta, NOME_0047));
      return pasta;
    }

    it("aplica só a 0054, sem checksum diferente, e a função deixa de devolver vetor obsoleto; a 0047 editada reprova o executor", async () => {
      banco = await criarBancoDeExecucao();
      const endereco = new URL(banco.url);
      const senha = () => randomBytes(18).toString("hex");
      const env: Record<string, string> = {
        NEON_HOST: endereco.host,
        NEON_DATABASE: banco.nome,
        JNF_APP_PASSWORD: senha(),
        JNF_MIGRA_PASSWORD: senha(),
        JNF_CARGA_PASSWORD: senha(),
        JNF_ASSISTENTE_PASSWORD: senha(),
        DATABASE_URL_OWNER: banco.url,
      };
      const url = urlDoPapel("migra", { agrupada: false }, env);
      const aviso = () => {};

      await comTravaDePapeis(banco.url, () =>
        bootstrapPapeis(banco?.url ?? "", {
          app: env.JNF_APP_PASSWORD as string,
          migra: env.JNF_MIGRA_PASSWORD as string,
          carga: env.JNF_CARGA_PASSWORD as string,
          assistente: env.JNF_ASSISTENTE_PASSWORD as string,
        }),
      );

      // ── o banco de antes: tudo até a 0053, com a 0047 ORIGINAL ──
      const antes = pastaDeAntes();
      const primeira = await executarMigracoes({ url, ambiente: "dev", pasta: antes, aviso });
      expect(primeira.aplicadas).toContain(NOME_0047);
      expect(primeira.aplicadas).not.toContain(NOME_0054);

      const admin = new pg.Client({ connectionString: banco.url });
      await admin.connect();
      const assistente = new pg.Client({
        connectionString: urlDoPapel("assistente", { agrupada: false }, env),
      });
      await assistente.connect();
      try {
        // Semente: um parágrafo com vetor CORRENTE e outro com vetor OBSOLETO (sha gravado diferente do do texto atual).
        const fonte = await admin.query<{ id: string }>(
          `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
         values ('imutavel-0047', 'Fonte de teste', 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/i', 'Origem de Teste', true)
         returning id`,
        );
        const fonteId = (fonte.rows[0] as { id: string }).id;
        await admin.query(
          `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo) values ('imutavel-0047/s1', $1, 's1', 1, 'Seção 1')`,
          [fonteId],
        );
        const CORRENTE = "imutavel-0047/s1/p1";
        const OBSOLETO = "imutavel-0047/s1/p2";
        const textos: Record<string, string> = {
          [CORRENTE]: "Texto corrente do parágrafo um.",
          [OBSOLETO]: "Texto editado depois da vetorização.",
        };
        let ordem = 0;
        for (const [id, texto] of Object.entries(textos)) {
          ordem += 1;
          await admin.query(
            `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto) values ($1, 'imutavel-0047/s1', $2, $3, 'en', $4)`,
            [id, ordem, `1.${ordem}`, texto],
          );
          const sha =
            id === CORRENTE
              ? createHash("sha256").update(texto, "utf8").digest("hex")
              : "d".repeat(64);
          await admin.query(
            `insert into acervo.assistente_vetor (paragrafo_id, modelo, fonte_id, dim, texto_sha256, v)
           values ($1, 'modelo-imutavel', $2::uuid, 1024, $3, $4::halfvec)`,
            [id, fonteId, sha, vet({ 0: 1 })],
          );
        }
        const buscar = async () =>
          (
            await assistente.query<{ paragrafo_id: string }>(
              "select paragrafo_id from acervo.recuperar_vetor($1::halfvec, 'modelo-imutavel', 20)",
              [vet({ 0: 1 })],
            )
          ).rows
            .map((l) => l.paragrafo_id)
            .sort();

        // Controle do defeito: a função da 0047 ORIGINAL devolve também o vetor obsoleto.
        expect(await buscar()).toEqual([CORRENTE, OBSOLETO].sort());

        // ── 0047 EDITADA no lugar: o executor reprova sobre o banco que já aplicou a original (o mutante pelo caminho real) ──
        const editada = mkdtempSync(path.join(tmpdir(), "jnf-migracoes-editada-"));
        pastas.push(editada);
        mkdirSync(editada, { recursive: true });
        for (const nome of readdirSync(PASTA_REAL).filter((n) => /^\d{4}_.+\.sql$/.test(n))) {
          copyFileSync(path.join(PASTA_REAL, nome), path.join(editada, nome));
        }
        writeFileSync(
          path.join(editada, NOME_0047),
          `${readFileSync(ORIGINAL_0047, "utf8")}\n-- editada no lugar\n`,
        );
        await expect(
          executarMigracoes({ url, ambiente: "dev", pasta: editada, aviso }),
        ).rejects.toThrow(
          /Checksum diferente para migração já aplicada: 0047_acervo_assistente_vetor\.sql/,
        );
        // Nada foi tocado: a função continua a antiga.
        expect(await buscar()).toEqual([CORRENTE, OBSOLETO].sort());

        // ── as migrações reais: só a 0054 está pendente, e o executor termina sem erro de checksum ──
        const depois = await executarMigracoes({ url, ambiente: "dev", aviso });
        // A 0054 é aplicada, sem erro de checksum, e NADA anterior a ela é reaplicado; as posteriores
        // (derivadas do diretório, não de lista à mão) vêm depois, em ordem.
        const reais = readdirSync(PASTA_REAL)
          .filter((n) => /^\d{4}_.+\.sql$/.test(n))
          .sort();
        expect(depois.aplicadas).toEqual(reais.filter((n) => n >= NOME_0054));
        expect(depois.aplicadas[0]).toBe(NOME_0054);
        expect(depois.aplicadas.filter((n) => n < NOME_0054)).toEqual([]);
        expect(await buscar()).toEqual([CORRENTE]);

        // Idempotência do executor: nada mais pendente.
        const de_novo = await executarMigracoes({ url, ambiente: "dev", aviso });
        expect(de_novo.aplicadas).toEqual([]);
      } finally {
        await assistente.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    }, 240_000);
  },
);
