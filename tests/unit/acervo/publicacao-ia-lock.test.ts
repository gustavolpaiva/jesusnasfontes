import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { montarLock } from "../../../scripts/acervo/preparar-publicacao-ia";
import {
  CAMINHO_LOCK_IA,
  ErroPublicacaoIa,
  lerLockIa,
  PASTA_IA,
  verificarPublicacaoIa,
} from "../../../scripts/acervo/publicacao-ia";

// O lock das fichas e dos Graus versionados (plano 02-28, D-26): arquivo fora do lock, no lock sem arquivo, com sha256 ou tamanho
// diferente, acima do orçamento ou acima do teto reprova, e a mensagem nunca traz texto de ficha.

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

function montar(arquivos: Record<string, string>) {
  const pasta = mkdtempSync(path.join(tmpdir(), "jnf-lock-ia-"));
  temporarios.push(pasta);
  mkdirSync(path.join(pasta, "fichas"));
  const mapa = new Map(Object.entries(arquivos));
  for (const [nome, texto] of mapa) writeFileSync(path.join(pasta, nome), texto);
  return { pasta, lock: montarLock(mapa, null), mapa };
}

const FICHA = "slug: a\ntitulo: A\n";
const GRAUS = "- afirmacao: x-a1\n  texto: t\n- afirmacao: x-a2\n  texto: t\n";
const base = () => montar({ "fichas/a.yaml": FICHA, "fichas/b.yaml": FICHA, "graus.yaml": GRAUS });

describe("o lock das fichas e dos Graus", () => {
  it("controle positivo: pasta e lock coerentes passam e contam fichas, Graus e bytes", () => {
    const { pasta, lock } = base();
    const r = verificarPublicacaoIa(pasta, lock);
    expect(r.fichas).toBe(2);
    expect(r.graus).toBe(2);
    expect(r.somaBytes).toBe(FICHA.length * 2 + GRAUS.length);
    expect(r.arquivos.map((a) => a.nome)).toEqual(["fichas/a.yaml", "fichas/b.yaml", "graus.yaml"]);
    expect(r.arquivos.every((a) => a.revisao === 1)).toBe(true);
  });

  it("os dados reais do produto conferem com o lock real", () => {
    const r = verificarPublicacaoIa(PASTA_IA, lerLockIa(CAMINHO_LOCK_IA));
    expect(r.fichas).toBeGreaterThan(0);
    expect(r.graus).toBeGreaterThan(0);
    expect(r.somaBytes).toBeLessThanOrEqual(lerLockIa(CAMINHO_LOCK_IA).orcamento_total_bytes);
  });

  it("arquivo fora do lock reprova, nomeando só o caminho", () => {
    const { pasta, lock } = base();
    writeFileSync(path.join(pasta, "fichas", "c.yaml"), FICHA);
    expect(() => verificarPublicacaoIa(pasta, lock)).toThrow("arquivo fichas/c.yaml: fora do lock");
  });

  it("entrada do lock sem o arquivo reprova", () => {
    const { pasta, lock } = base();
    rmSync(path.join(pasta, "fichas", "b.yaml"));
    expect(() => verificarPublicacaoIa(pasta, lock)).toThrow(
      "arquivo fichas/b.yaml: está no lock, mas o arquivo não existe",
    );
  });

  it("tamanho e sha256 diferentes do lock reprovam, sem trazer o texto", () => {
    const a = base();
    writeFileSync(path.join(a.pasta, "fichas", "a.yaml"), `${FICHA}x`);
    expect(() => verificarPublicacaoIa(a.pasta, a.lock)).toThrow(/tamanho diferente do lock/);
    const b = base();
    writeFileSync(path.join(b.pasta, "fichas", "a.yaml"), FICHA.replace("A", "B")); // mesmo tamanho
    let msg = "";
    try {
      verificarPublicacaoIa(b.pasta, b.lock);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/sha256 diferente do lock/);
    expect(msg).not.toContain("titulo");
  });

  it("orçamento por arquivo e total, e os tetos de fichas e de Graus (limites inclusivos)", () => {
    const { pasta, lock } = base();
    expect(() =>
      verificarPublicacaoIa(pasta, { ...lock, orcamento_arquivo_bytes: GRAUS.length }),
    ).not.toThrow();
    expect(() =>
      verificarPublicacaoIa(pasta, { ...lock, orcamento_arquivo_bytes: GRAUS.length - 1 }),
    ).toThrow(/acima de orcamento_arquivo_bytes/);
    const total = FICHA.length * 2 + GRAUS.length;
    expect(() =>
      verificarPublicacaoIa(pasta, { ...lock, orcamento_total_bytes: total }),
    ).not.toThrow();
    expect(() =>
      verificarPublicacaoIa(pasta, { ...lock, orcamento_total_bytes: total - 1 }),
    ).toThrow(/acima de orcamento_total_bytes/);
    expect(() => verificarPublicacaoIa(pasta, { ...lock, teto_fichas: 2 })).not.toThrow();
    expect(() => verificarPublicacaoIa(pasta, { ...lock, teto_fichas: 1 })).toThrow(
      /acima de teto_fichas/,
    );
    expect(() => verificarPublicacaoIa(pasta, { ...lock, teto_graus: 2 })).not.toThrow();
    expect(() => verificarPublicacaoIa(pasta, { ...lock, teto_graus: 1 })).toThrow(
      /acima de teto_graus/,
    );
  });

  it("item estranho na pasta (fora de fichas/ e graus.yaml) reprova", () => {
    const { pasta, lock } = base();
    writeFileSync(path.join(pasta, "notas.md"), "x");
    expect(() => verificarPublicacaoIa(pasta, lock)).toThrow(ErroPublicacaoIa);
  });

  it("a revisão sobe só no arquivo cujo conteúdo mudou e nunca desce", () => {
    const um = base();
    const mapa = new Map(um.mapa);
    mapa.set("fichas/a.yaml", `${FICHA}tese: nova\n`);
    const dois = montarLock(mapa, um.lock);
    expect(dois.arquivos["fichas/a.yaml"]?.revisao).toBe(2);
    expect(dois.arquivos["fichas/b.yaml"]?.revisao).toBe(1);
    expect(dois.arquivos["graus.yaml"]?.revisao).toBe(1);
    // Voltar ao conteúdo antigo NÃO baixa a revisão: sobe de novo (o conteúdo é de outra versão).
    const tres = montarLock(um.mapa, dois);
    expect(tres.arquivos["fichas/a.yaml"]?.revisao).toBe(3);
  });

  it("a geração é o relógio do conjunto: arquivo novo num lock existente nasce com a revisão MAIOR que ela, e ela não desce quando o de maior revisão sai", () => {
    const um = base();
    expect(um.lock.geracao).toBe(1);
    expect(Object.values(um.lock.arquivos).every((a) => a.revisao === 1)).toBe(true);
    // Muda a ficha a (revisão 2) e acrescenta uma ficha nova: a nova nasce com 3, maior que todas, e a geração vai a 3.
    const mapa = new Map(um.mapa);
    mapa.set("fichas/a.yaml", `${FICHA}tese: nova\n`);
    mapa.set("fichas/c.yaml", FICHA);
    const dois = montarLock(mapa, um.lock);
    expect(dois.arquivos["fichas/a.yaml"]?.revisao).toBe(2);
    expect(dois.arquivos["fichas/c.yaml"]?.revisao).toBe(3);
    expect(dois.geracao).toBe(3);
    // A ficha de maior revisão SAI do conjunto: o maior número do lock cai para 2, a geração fica em 3.
    mapa.delete("fichas/c.yaml");
    const tres = montarLock(mapa, dois);
    expect(Math.max(...Object.values(tres.arquivos).map((a) => a.revisao))).toBe(2);
    expect(tres.geracao).toBe(3);
    // Sem nenhuma mudança a geração é a mesma (idempotente).
    expect(montarLock(mapa, tres)).toEqual(tres);
    // A ficha que VOLTA depois de ter saído nasce com a revisão maior que a geração.
    mapa.set("fichas/c.yaml", FICHA);
    expect(montarLock(mapa, tres).arquivos["fichas/c.yaml"]?.revisao).toBe(4);
  });

  it("um lock antigo, sem geração, vale como a maior revisão dos arquivos; geração menor que ela reprova", () => {
    const { pasta, lock } = base();
    const caminho = path.join(pasta, "..", `${path.basename(pasta)}.lock-antigo.json`);
    const { geracao: _fora, ...antigo } = lock;
    writeFileSync(caminho, JSON.stringify(antigo));
    expect(lerLockIa(caminho).geracao).toBe(1);
    writeFileSync(
      caminho,
      JSON.stringify({
        ...lock,
        geracao: 1,
        arquivos: {
          ...lock.arquivos,
          "graus.yaml": { ...lock.arquivos["graus.yaml"], revisao: 5 },
        },
      }),
    );
    expect(() => lerLockIa(caminho)).toThrow(/geracao menor que a maior revisao/);
    rmSync(caminho, { force: true });
  });

  it("lock ausente ou fora do formato reprova com texto fixo", () => {
    expect(() => lerLockIa("/caminho/que/nao/existe.json")).toThrow(/ausente ou ilegível/);
  });
});
