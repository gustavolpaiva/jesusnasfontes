import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ErroChecksum, type Obter, sha256 } from "../../../scripts/ingest/fontes";
import { verificarMapa } from "../../../scripts/mapa/cli-lock";
import { type Derivador, derivarConjunto } from "../../../scripts/mapa/derivar";
import {
  ALVOS,
  conferirLock,
  ErroLock,
  lerLock,
  metadadosSemBruto,
  ORIGEM_DOS_TEXTOS_DE_IA,
  travar,
} from "../../../scripts/mapa/lock";

const bytes = (s: string) => new TextEncoder().encode(s);

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});
const pasta = () => {
  const d = mkdtempSync(path.join(tmpdir(), "jnf-mapa-lock-"));
  temporarios.push(d);
  return d;
};

const BRUTO = "bruto do conjunto";
const SHA = sha256(bytes(BRUTO));

const YAML_ORIGEM = `id: exemplo
nome: Conjunto de exemplo
versao: 2026-11-29
arquivos:
  - nome: dados.txt
    url: https://exemplo.org/dados.txt
    sha256: ${SHA}
    limite_bytes: 4096
licenca:
  nome: CC BY 4.0
  url: https://exemplo.org/licenca
  trecho_lido: Trecho literal lido na origem.
  lida_em: 2026-11-29
`;

const registrarOrigem = (dir: string, yaml: string = YAML_ORIGEM, id = "exemplo") => {
  writeFileSync(path.join(dir, `${id}.yaml`), yaml);
};

const metadadosDe = (...caminhos: string[]) => {
  const metadados: Record<string, { origem_id: string; bruto_sha256: string }> = {};
  for (const caminho of caminhos) metadados[caminho] = { origem_id: "exemplo", bruto_sha256: SHA };
  return metadados;
};

/** Pasta de derivados travada (o lock fica FORA da pasta escaneada, como no data/ do produto). */
const montarDerivados = (conteudos: Record<string, string>) => {
  const base = pasta();
  const dirArquivos = path.join(base, "derivados");
  mkdirSync(dirArquivos, { recursive: true });
  for (const [nome, conteudo] of Object.entries(conteudos))
    writeFileSync(path.join(dirArquivos, nome), conteudo);
  const caminhoLock = path.join(base, "mapa-derivados.lock.json");
  const travado = travar("derivados", {
    pasta: dirArquivos,
    caminhoLock,
    metadados: metadadosDe(...Object.keys(conteudos).map((n) => `mapa-derivados/${n}`)),
  });
  return { base, dirArquivos, caminhoLock, travado };
};

/** Lock do alvo ia escrito à mão (para os testes de orçamento, que o `travar` recusaria gravar). */
const montarIa = (conteudos: Record<string, string>) => {
  const base = pasta();
  const dirArquivos = path.join(base, "ia");
  mkdirSync(dirArquivos, { recursive: true });
  const derivados: Record<string, unknown> = {};
  for (const [nome, conteudo] of Object.entries(conteudos)) {
    writeFileSync(path.join(dirArquivos, nome), conteudo);
    derivados[`mapa-ia/${nome}`] = {
      sha256: sha256(bytes(conteudo)),
      bytes: Buffer.byteLength(conteudo),
      origem_id: "exemplo",
      bruto_sha256: SHA,
    };
  }
  const caminhoLock = path.join(base, "mapa-ia.lock.json");
  writeFileSync(
    caminhoLock,
    `${JSON.stringify(
      {
        orcamento_arquivo_bytes: ALVOS.ia.orcamentoArquivoBytes,
        orcamento_total_bytes: ALVOS.ia.orcamentoTotalBytes,
        geracao: 1,
        derivados,
      },
      null,
      2,
    )}\n`,
  );
  return { base, dirArquivos, caminhoLock };
};

describe("lerLock (contrato do lock)", () => {
  it("lock ausente ou ilegível reprova", () => {
    expect(() =>
      conferirLock("derivados", {
        pasta: pasta(),
        caminhoLock: path.join(tmpdir(), "jnf-nao-existe.json"),
      }),
    ).toThrow(ErroLock);
  });

  it("campo desconhecido no lock reprova", () => {
    const m = montarDerivados({ "a.json": "a" });
    const lock = JSON.parse(readFileSync(m.caminhoLock, "utf8")) as Record<string, unknown>;
    lock.extra = 1;
    writeFileSync(m.caminhoLock, JSON.stringify(lock));
    expect(() =>
      conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).toThrow(/fora do formato/);
  });

  it("chave fora da pasta do alvo reprova", () => {
    const m = montarIa({ "a.yaml": "a" });
    const lock = JSON.parse(readFileSync(m.caminhoLock, "utf8")) as {
      derivados: Record<string, unknown>;
    };
    const entrada = lock.derivados["mapa-ia/a.yaml"];
    delete lock.derivados["mapa-ia/a.yaml"];
    lock.derivados["mapa-derivados/a.yaml"] = entrada;
    writeFileSync(m.caminhoLock, JSON.stringify(lock));
    expect(() => conferirLock("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock })).toThrow(
      /fora da pasta/,
    );
  });

  it("orçamento do lock diferente do configurado para o alvo reprova", () => {
    const m = montarIa({ "a.yaml": "a" });
    const lock = JSON.parse(readFileSync(m.caminhoLock, "utf8")) as {
      orcamento_arquivo_bytes: number;
    };
    lock.orcamento_arquivo_bytes = 999999999;
    writeFileSync(m.caminhoLock, JSON.stringify(lock));
    expect(() => conferirLock("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock })).toThrow(
      /orcamento_arquivo_bytes/,
    );
  });
});

describe("conferirLock (os seis motivos de reprovação)", () => {
  it("tudo conferindo devolve o lock", () => {
    const m = montarDerivados({ "a.json": "conteúdo a", "b.json": "conteúdo b" });
    const lock = conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock });
    expect(lock.geracao).toBe(1);
    expect(Object.keys(lock.derivados).sort()).toEqual([
      "mapa-derivados/a.json",
      "mapa-derivados/b.json",
    ]);
  });

  it("1: arquivo da pasta que não está no lock", () => {
    const m = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(m.dirArquivos, "b.json"), "novo");
    expect(() =>
      conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).toThrow(/fora do lock/);
  });

  it("2: arquivo do lock ausente em disco", () => {
    const m = montarDerivados({ "a.json": "a", "b.json": "b" });
    rmSync(path.join(m.dirArquivos, "b.json"));
    expect(() =>
      conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).toThrow(/não existe/);
  });

  it("3: sha256 ou bytes diferentes do lock", () => {
    // mesmo número de bytes, outro conteúdo: só o sha256 acusa
    const mSha = montarDerivados({ "a.json": "conteúdo" });
    writeFileSync(path.join(mSha.dirArquivos, "a.json"), "xonteúdo");
    expect(() =>
      conferirLock("derivados", { pasta: mSha.dirArquivos, caminhoLock: mSha.caminhoLock }),
    ).toThrow(/sha256 diferente/);

    const mBytes = montarDerivados({ "a.json": "conteúdo" });
    const lock = JSON.parse(readFileSync(mBytes.caminhoLock, "utf8")) as {
      derivados: Record<string, { bytes: number }>;
    };
    const entrada = lock.derivados["mapa-derivados/a.json"];
    if (entrada) entrada.bytes = 999;
    writeFileSync(mBytes.caminhoLock, JSON.stringify(lock));
    expect(() =>
      conferirLock("derivados", { pasta: mBytes.dirArquivos, caminhoLock: mBytes.caminhoLock }),
    ).toThrow(/tamanho diferente/);
  });

  it("4: arquivo vazio reprova (test -s lógico)", () => {
    const m = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(m.dirArquivos, "a.json"), "");
    expect(() =>
      conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).toThrow(/arquivo vazio/);
  });

  it("5: arquivo e total acima do orçamento (alvo ia: 1 MiB por arquivo e no total)", () => {
    const mAcimaArquivo = montarIa({ "a.yaml": "x".repeat(1536 * 1024) });
    expect(() =>
      conferirLock("ia", {
        pasta: mAcimaArquivo.dirArquivos,
        caminhoLock: mAcimaArquivo.caminhoLock,
      }),
    ).toThrow(/acima de orcamento_arquivo_bytes/);

    const mAcimaTotal = montarIa({
      "a.yaml": "x".repeat(600 * 1024),
      "b.yaml": "x".repeat(600 * 1024),
    });
    expect(() =>
      conferirLock("ia", { pasta: mAcimaTotal.dirArquivos, caminhoLock: mAcimaTotal.caminhoLock }),
    ).toThrow(/soma acima de orcamento_total_bytes/);
  });

  it("6: geracao menor que a anterior reprova (nunca para trás)", () => {
    const m = montarDerivados({ "a.json": "a" });
    expect(() =>
      conferirLock("derivados", {
        pasta: m.dirArquivos,
        caminhoLock: m.caminhoLock,
        geracaoAnterior: 5,
      }),
    ).toThrow(/menor que a anterior/);
  });
});

describe("travar (geração monótona e serialização determinística)", () => {
  it("primeira trava grava geracao 1, com sha256, bytes, origem_id e bruto_sha256", () => {
    const m = montarDerivados({ "a.json": "conteúdo a" });
    expect(m.travado).toEqual({ mudou: true, geracao: 1 });
    const lock = lerLock("derivados", m.caminhoLock);
    expect(lock.derivados["mapa-derivados/a.json"]).toEqual({
      sha256: sha256(bytes("conteúdo a")),
      bytes: Buffer.byteLength("conteúdo a"),
      origem_id: "exemplo",
      bruto_sha256: SHA,
    });
  });

  it("serialização determinística: chaves ordenadas, LF, quebra de linha final, sem data", () => {
    const m = montarDerivados({ "b.json": "b", "a.json": "a", "c.json": "c" });
    const texto = readFileSync(m.caminhoLock, "utf8");
    expect(texto.endsWith("}\n")).toBe(true);
    expect(texto).not.toContain("\r");
    const lock = JSON.parse(texto) as { derivados: Record<string, unknown> };
    expect(Object.keys(lock.derivados)).toEqual([
      "mapa-derivados/a.json",
      "mapa-derivados/b.json",
      "mapa-derivados/c.json",
    ]);
    expect(Object.keys(lock)).toEqual([
      "orcamento_arquivo_bytes",
      "orcamento_total_bytes",
      "geracao",
      "derivados",
    ]);
  });

  it("conteúdo inalterado: não regrava e a geração não sobe", () => {
    const m = montarDerivados({ "a.json": "a" });
    const antes = readFileSync(m.caminhoLock, "utf8");
    const r = travar("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock });
    expect(r).toEqual({ mudou: false, geracao: 1 });
    expect(readFileSync(m.caminhoLock, "utf8")).toBe(antes);
  });

  it("conteúdo mudou: regrava e a geração sobe 1; depois não desce", () => {
    const m = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(m.dirArquivos, "a.json"), "mudou");
    const r1 = travar("derivados", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: metadadosDe("mapa-derivados/a.json"),
    });
    expect(r1).toEqual({ mudou: true, geracao: 2 });
    const r2 = travar("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock });
    expect(r2).toEqual({ mudou: false, geracao: 2 });
  });

  it("arquivo removido sai do lock e a geração sobe", () => {
    const m = montarDerivados({ "a.json": "a", "b.json": "b" });
    rmSync(path.join(m.dirArquivos, "a.json"));
    const r = travar("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock });
    expect(r.mudou).toBe(true);
    expect(r.geracao).toBe(2);
    expect(Object.keys(lerLock("derivados", m.caminhoLock).derivados)).toEqual([
      "mapa-derivados/b.json",
    ]);
  });

  it("arquivo novo ou mudado sem metadados de origem reprova com o comando", () => {
    const mNovo = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(mNovo.dirArquivos, "novo.json"), "novo");
    expect(() =>
      travar("derivados", { pasta: mNovo.dirArquivos, caminhoLock: mNovo.caminhoLock }),
    ).toThrow(/sem metadados de origem \(rode mapa:derivar/);

    const mMudou = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(mMudou.dirArquivos, "a.json"), "mudou");
    expect(() =>
      travar("derivados", { pasta: mMudou.dirArquivos, caminhoLock: mMudou.caminhoLock }),
    ).toThrow(/sem metadados de origem \(rode mapa:derivar/);
  });

  it("item fora do contrato na pasta reprova (nada de arquivo escondido ou maiúsculo)", () => {
    const m = montarDerivados({ "a.json": "a" });
    writeFileSync(path.join(m.dirArquivos, ".DS_Store"), "lixo");
    expect(() =>
      travar("derivados", {
        pasta: m.dirArquivos,
        caminhoLock: m.caminhoLock,
        metadados: metadadosDe("mapa-derivados/.DS_Store"),
      }),
    ).toThrow(/fora do contrato/);
  });

  it("arquivo em subpasta vira chave com o caminho relativo a data/", () => {
    const m = montarDerivados({ "a.json": "a" });
    mkdirSync(path.join(m.dirArquivos, "fichas"), { recursive: true });
    writeFileSync(path.join(m.dirArquivos, "fichas", "x.yaml"), "x");
    travar("derivados", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: metadadosDe("mapa-derivados/fichas/x.yaml"),
    });
    expect(Object.keys(lerLock("derivados", m.caminhoLock).derivados).sort()).toEqual([
      "mapa-derivados/a.json",
      "mapa-derivados/fichas/x.yaml",
    ]);
  });
});

describe("derivarConjunto (despachante mapa:derivar)", () => {
  const montarOrigem = (yaml: string = YAML_ORIGEM) => {
    const dirOrigens = pasta();
    registrarOrigem(dirOrigens, yaml);
    const dirBruto = pasta();
    mkdirSync(path.join(dirBruto, "exemplo"), { recursive: true });
    writeFileSync(path.join(dirBruto, "exemplo", "dados.txt"), BRUTO);
    return { dirOrigens, dirBruto };
  };

  const opcoesBase = (m: { dirOrigens: string; dirBruto: string }, derivador: Derivador) => {
    const base = pasta();
    return {
      pastaOrigens: m.dirOrigens,
      pastaBruto: m.dirBruto,
      pastaDerivados: path.join(base, "derivados"),
      caminhoLockDerivados: path.join(base, "mapa-derivados.lock.json"),
      pastaIa: path.join(base, "ia"),
      caminhoLockIa: path.join(base, "mapa-ia.lock.json"),
      carregarDerivador: async () => derivador,
    };
  };

  it("entrega ao derivador só bruto conferido, grava o derivado e trava o lock", async () => {
    const m = montarOrigem();
    const derivador: Derivador = (brutos) => {
      expect(brutos).toHaveLength(1);
      expect(brutos[0]?.nome).toBe("dados.txt");
      expect(brutos[0]?.sha256).toBe(SHA);
      expect(new TextDecoder().decode(brutos[0]?.conteudo ?? new Uint8Array())).toBe(BRUTO);
      return {
        alvo: "derivados",
        arquivos: [{ caminho: "exemplo.json", conteudo: '{"ok":true}\n', bruto_sha256: SHA }],
      };
    };
    const opcoes = opcoesBase(m, derivador);
    const r = await derivarConjunto("exemplo", opcoes);
    expect(readFileSync(path.join(opcoes.pastaDerivados, "exemplo.json"), "utf8")).toBe(
      '{"ok":true}\n',
    );
    expect(r.travado.mudou).toBe(true);
    const lock = lerLock("derivados", opcoes.caminhoLockDerivados);
    expect(lock.geracao).toBe(1);
    expect(lock.derivados["mapa-derivados/exemplo.json"]).toEqual({
      sha256: sha256(bytes('{"ok":true}\n')),
      bytes: Buffer.byteLength('{"ok":true}\n'),
      origem_id: "exemplo",
      bruto_sha256: SHA,
    });
  });

  it("recusa derivar sem sha256 do bruto no registro", async () => {
    const m = montarOrigem(YAML_ORIGEM.replace(`sha256: ${SHA}`, "sha256: null"));
    const derivador: Derivador = () => {
      throw new Error("não devia derivar");
    };
    await expect(derivarConjunto("exemplo", opcoesBase(m, derivador))).rejects.toThrow(
      /rode mapa:baixar --fixar/,
    );
  });

  it("recusa bruto com sha256 diferente do registro, antes de carregar o derivador", async () => {
    const m = montarOrigem();
    writeFileSync(path.join(m.dirBruto, "exemplo", "dados.txt"), "adulterado");
    const carregarDerivador = async () => {
      throw new Error("não devia carregar o derivador");
    };
    const opcoes = {
      ...opcoesBase(m, () => ({ alvo: "derivados" as const, arquivos: [] })),
      carregarDerivador,
    };
    await expect(derivarConjunto("exemplo", opcoes)).rejects.toBeInstanceOf(ErroChecksum);
  });

  it("recusa bruto ausente em cache", async () => {
    const m = montarOrigem();
    rmSync(path.join(m.dirBruto, "exemplo", "dados.txt"));
    await expect(
      derivarConjunto(
        "exemplo",
        opcoesBase(m, () => ({ alvo: "derivados", arquivos: [] })),
      ),
    ).rejects.toThrow(/bruto ausente/);
  });

  it("recusa origem fora do registro", async () => {
    const m = montarOrigem();
    await expect(
      derivarConjunto(
        "nao-existe",
        opcoesBase(m, () => ({ alvo: "derivados", arquivos: [] })),
      ),
    ).rejects.toThrow(/fora do registro/);
  });

  it("recusa caminho de derivado com ..", async () => {
    const m = montarOrigem();
    const derivador: Derivador = () => ({
      alvo: "derivados",
      arquivos: [{ caminho: "../fora.json", conteudo: "x", bruto_sha256: SHA }],
    });
    await expect(derivarConjunto("exemplo", opcoesBase(m, derivador))).rejects.toThrow(
      /caminho de derivado recusado/,
    );
  });

  it("recusa bruto_sha256 fora do registro do conjunto", async () => {
    const m = montarOrigem();
    const derivador: Derivador = () => ({
      alvo: "derivados",
      arquivos: [
        { caminho: "exemplo.json", conteudo: "x", bruto_sha256: sha256(bytes("outro bruto")) },
      ],
    });
    await expect(derivarConjunto("exemplo", opcoesBase(m, derivador))).rejects.toThrow(
      /bruto_sha256 .* fora do registro/,
    );
  });

  it("recusa derivado acima do orçamento por arquivo, sem gravar", async () => {
    const m = montarOrigem();
    const derivador: Derivador = () => ({
      alvo: "ia",
      arquivos: [
        { caminho: "temas.yaml", conteudo: "x".repeat(2 * 1024 * 1024), bruto_sha256: SHA },
      ],
    });
    const opcoes = opcoesBase(m, derivador);
    await expect(derivarConjunto("exemplo", opcoes)).rejects.toThrow(
      /acima de orcamento_arquivo_bytes/,
    );
    expect(existsSync(path.join(opcoes.pastaIa, "temas.yaml"))).toBe(false);
  });

  it("derivador de alvo ia grava na pasta e no lock do ia", async () => {
    const m = montarOrigem();
    const derivador: Derivador = () => ({
      alvo: "ia",
      arquivos: [{ caminho: "temas.yaml", conteudo: "temas: []\n", bruto_sha256: SHA }],
    });
    const opcoes = opcoesBase(m, derivador);
    await derivarConjunto("exemplo", opcoes);
    expect(readFileSync(path.join(opcoes.pastaIa, "temas.yaml"), "utf8")).toBe("temas: []\n");
    expect(lerLock("ia", opcoes.caminhoLockIa).derivados["mapa-ia/temas.yaml"]?.bruto_sha256).toBe(
      SHA,
    );
  });
});

describe("verificarMapa (mapa:verificar)", () => {
  const montarTudo = (origemId = "exemplo") => {
    const pastaOrigens = pasta();
    registrarOrigem(pastaOrigens);
    const derivados = montarDerivadosComOrigem(origemId);
    const ia = montarIaComOrigem(origemId);
    const obter: Obter = async () => bytes(BRUTO);
    return {
      pastaOrigens,
      obter,
      pastaDerivados: derivados.dirArquivos,
      caminhoLockDerivados: derivados.caminhoLock,
      pastaIa: ia.dirArquivos,
      caminhoLockIa: ia.caminhoLock,
    };
  };

  const montarDerivadosComOrigem = (origemId: string) => {
    const base = pasta();
    const dirArquivos = path.join(base, "derivados");
    mkdirSync(dirArquivos, { recursive: true });
    writeFileSync(path.join(dirArquivos, "a.json"), "conteúdo a");
    const caminhoLock = path.join(base, "mapa-derivados.lock.json");
    travar("derivados", {
      pasta: dirArquivos,
      caminhoLock,
      metadados: { "mapa-derivados/a.json": { origem_id: origemId, bruto_sha256: SHA } },
    });
    return { dirArquivos, caminhoLock };
  };

  const montarIaComOrigem = (origemId: string) => {
    const base = pasta();
    const dirArquivos = path.join(base, "ia");
    mkdirSync(dirArquivos, { recursive: true });
    writeFileSync(path.join(dirArquivos, "temas.yaml"), "temas: []\n");
    const caminhoLock = path.join(base, "mapa-ia.lock.json");
    travar("ia", {
      pasta: dirArquivos,
      caminhoLock,
      metadados: { "mapa-ia/temas.yaml": { origem_id: origemId, bruto_sha256: SHA } },
    });
    return { dirArquivos, caminhoLock };
  };

  it("offline confere os dois alvos e sai 0", async () => {
    const m = montarTudo();
    const r = await verificarMapa(m);
    expect(r.codigo).toBe(0);
    expect(r.linhas.some((l) => l.startsWith("OK derivados"))).toBe(true);
    expect(r.linhas.some((l) => l.startsWith("OK ia"))).toBe(true);
  });

  it("arquivo fora do lock reprova o alvo e sai 1", async () => {
    const m = montarTudo();
    writeFileSync(path.join(m.pastaDerivados, "solto.json"), "solto");
    const r = await verificarMapa(m);
    expect(r.codigo).toBe(1);
    expect(
      r.linhas.some((l) => l.startsWith("REPROVADO derivados") && l.includes("fora do lock")),
    ).toBe(true);
  });

  it("--origem reconsulta a origem, confere o bruto e sai 0", async () => {
    const m = montarTudo();
    const r = await verificarMapa({ ...m, origem: true });
    expect(r.codigo).toBe(0);
    expect(r.linhas.some((l) => l.includes("OK origem exemplo"))).toBe(true);
  });

  it("--origem reprova bruto regravado na origem", async () => {
    const m = montarTudo();
    const r = await verificarMapa({
      ...m,
      origem: true,
      obter: async () => bytes("bruto regravado na origem"),
    });
    expect(r.codigo).toBe(1);
    expect(r.linhas.some((l) => l.startsWith("REPROVADO origem exemplo"))).toBe(true);
  });

  it("--origem reprova origem_id do lock fora do registro", async () => {
    const m = montarTudo("desconhecida");
    const r = await verificarMapa({ ...m, origem: true });
    expect(r.codigo).toBe(1);
    expect(r.linhas.some((l) => l.startsWith("REPROVADO") && l.includes("desconhecida"))).toBe(
      true,
    );
  });
});

// Textos escritos por modelo (alvo ia) não têm bruto de origem; o alvo derivados nunca os aceita (plano 03-28).
describe("travar ia sem bruto de origem (e a trava de derivados que não afrouxa)", () => {
  const montarIaSemBruto = (conteudos: Record<string, string>) => {
    const base = pasta();
    const dirArquivos = path.join(base, "ia");
    mkdirSync(dirArquivos, { recursive: true });
    for (const [nome, conteudo] of Object.entries(conteudos))
      writeFileSync(path.join(dirArquivos, nome), conteudo);
    const caminhoLock = path.join(base, "mapa-ia.lock.json");
    return { dirArquivos, caminhoLock };
  };

  const lockEscritoAMao = (
    alvo: "ia" | "derivados",
    entrada: Record<string, unknown>,
    arquivo: string,
  ) => {
    const base = pasta();
    const dirArquivos = path.join(base, alvo);
    mkdirSync(dirArquivos, { recursive: true });
    writeFileSync(path.join(dirArquivos, arquivo), "conteúdo");
    const caminhoLock = path.join(base, `mapa-${alvo}.lock.json`);
    writeFileSync(
      caminhoLock,
      `${JSON.stringify({
        orcamento_arquivo_bytes: ALVOS[alvo].orcamentoArquivoBytes,
        orcamento_total_bytes: ALVOS[alvo].orcamentoTotalBytes,
        geracao: 1,
        derivados: { [`${ALVOS[alvo].prefixo}/${arquivo}`]: entrada },
      })}\n`,
    );
    return { dirArquivos, caminhoLock };
  };
  const shaDoConteudo = sha256(bytes("conteúdo"));
  const entradaSemBruto = {
    sha256: shaDoConteudo,
    bytes: Buffer.byteLength("conteúdo"),
    origem_id: "textos-ia-mapa",
    bruto_sha256: shaDoConteudo,
    sem_bruto: true,
  };

  it("grava a entrada com o sha256 do próprio arquivo no lugar do bruto e a marca sem_bruto", () => {
    const m = montarIaSemBruto({ "a.yaml": "a: 1\n", "b.json": "{}" });
    const r = travar("ia", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: metadadosSemBruto(ORIGEM_DOS_TEXTOS_DE_IA, m.dirArquivos),
    });
    expect(r).toEqual({ mudou: true, geracao: 1 });
    const lock = lerLock("ia", m.caminhoLock);
    const a = lock.derivados["mapa-ia/a.yaml"];
    expect(a?.origem_id).toBe(ORIGEM_DOS_TEXTOS_DE_IA);
    expect(a?.sem_bruto).toBe(true);
    expect(a?.bruto_sha256).toBe(a?.sha256);
    expect(a?.sha256).toBe(sha256(bytes("a: 1\n")));
    expect(() =>
      conferirLock("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).not.toThrow();
  });

  it("os metadados explícitos têm uma entrada por arquivo da pasta, em subpasta também", () => {
    const m = montarIaSemBruto({ "a.yaml": "a" });
    mkdirSync(path.join(m.dirArquivos, "sub"), { recursive: true });
    writeFileSync(path.join(m.dirArquivos, "sub", "x.json"), "x");
    expect(Object.keys(metadadosSemBruto("textos-ia-mapa", m.dirArquivos)).sort()).toEqual([
      "mapa-ia/a.yaml",
      "mapa-ia/sub/x.json",
    ]);
  });

  it("serialização determinística e regravação só quando o conteúdo muda", () => {
    const m = montarIaSemBruto({ "a.yaml": "a" });
    const metadados = metadadosSemBruto("textos-ia-mapa", m.dirArquivos);
    travar("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock, metadados });
    const antes = readFileSync(m.caminhoLock, "utf8");
    expect(antes.endsWith("\n")).toBe(true);
    const r = travar("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock });
    expect(r).toEqual({ mudou: false, geracao: 1 });
    expect(readFileSync(m.caminhoLock, "utf8")).toBe(antes);
  });

  it("arquivo de IA mudado sem metadados reprova (o caminho sem bruto não é implícito)", () => {
    const m = montarIaSemBruto({ "a.yaml": "a" });
    travar("ia", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: metadadosSemBruto("textos-ia-mapa", m.dirArquivos),
    });
    writeFileSync(path.join(m.dirArquivos, "a.yaml"), "mudou");
    expect(() => travar("ia", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock })).toThrow(
      /mudou sem metadados de origem/,
    );
  });

  it("o alvo ia segue aceitando o caminho com bruto, e a marca sem_bruto com bruto_sha256 junto reprova", () => {
    const m = montarIaSemBruto({ "a.yaml": "a" });
    expect(() =>
      travar("ia", {
        pasta: m.dirArquivos,
        caminhoLock: m.caminhoLock,
        metadados: {
          "mapa-ia/a.yaml": { origem_id: "exemplo", sem_bruto: true, bruto_sha256: SHA } as never,
        },
      }),
    ).toThrow(/contraditórios/);
    travar("ia", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: { "mapa-ia/a.yaml": { origem_id: "exemplo", bruto_sha256: SHA } },
    });
    expect(lerLock("ia", m.caminhoLock).derivados["mapa-ia/a.yaml"]?.sem_bruto).toBeUndefined();
  });

  it("DERIVADOS: travar com sem_bruto reprova e não grava lock (a trava de derivados não afrouxa)", () => {
    const base = pasta();
    const dirArquivos = path.join(base, "derivados");
    mkdirSync(dirArquivos, { recursive: true });
    writeFileSync(path.join(dirArquivos, "a.json"), "a");
    const caminhoLock = path.join(base, "mapa-derivados.lock.json");
    expect(() =>
      travar("derivados", {
        pasta: dirArquivos,
        caminhoLock,
        metadados: { "mapa-derivados/a.json": { origem_id: "exemplo", sem_bruto: true } },
      }),
    ).toThrow(/só é aceito no alvo ia/);
    expect(existsSync(caminhoLock)).toBe(false);
  });

  it("DERIVADOS: metadados sem bruto_sha256 (ausente, vazio ou inválido) reprovam, arquivo novo e mudado", () => {
    const base = pasta();
    const dirArquivos = path.join(base, "derivados");
    mkdirSync(dirArquivos, { recursive: true });
    writeFileSync(path.join(dirArquivos, "a.json"), "a");
    const caminhoLock = path.join(base, "mapa-derivados.lock.json");
    for (const ruim of [undefined, "", "abc"]) {
      expect(() =>
        travar("derivados", {
          pasta: dirArquivos,
          caminhoLock,
          metadados: {
            "mapa-derivados/a.json": { origem_id: "exemplo", bruto_sha256: ruim as never },
          },
        }),
      ).toThrow(/bruto_sha256 válido/);
    }
    expect(existsSync(caminhoLock)).toBe(false);
    // o caminho certo grava; mudar o arquivo e tentar de novo sem bruto reprova
    travar("derivados", {
      pasta: dirArquivos,
      caminhoLock,
      metadados: metadadosDe("mapa-derivados/a.json"),
    });
    writeFileSync(path.join(dirArquivos, "a.json"), "mudou");
    expect(() =>
      travar("derivados", {
        pasta: dirArquivos,
        caminhoLock,
        metadados: { "mapa-derivados/a.json": { origem_id: "exemplo", sem_bruto: true } },
      }),
    ).toThrow(/só é aceito no alvo ia/);
  });

  it("DERIVADOS: lock escrito à mão com entrada sem_bruto não é lido (lerLock e conferirLock reprovam)", () => {
    const m = lockEscritoAMao("derivados", entradaSemBruto, "a.json");
    expect(() => lerLock("derivados", m.caminhoLock)).toThrow(/só vale no alvo ia/);
    expect(() =>
      conferirLock("derivados", { pasta: m.dirArquivos, caminhoLock: m.caminhoLock }),
    ).toThrow(/só vale no alvo ia/);
    // o mesmo lock é legível no alvo ia (a exceção é daquele alvo, e só dele)
    const ia = lockEscritoAMao("ia", entradaSemBruto, "a.json");
    expect(() =>
      conferirLock("ia", { pasta: ia.dirArquivos, caminhoLock: ia.caminhoLock }),
    ).not.toThrow();
  });

  it("IA: sem_bruto com bruto_sha256 diferente do sha256 do arquivo reprova", () => {
    const m = lockEscritoAMao("ia", { ...entradaSemBruto, bruto_sha256: SHA }, "a.json");
    expect(() => lerLock("ia", m.caminhoLock)).toThrow(/fora do formato: .*bruto_sha256/);
  });

  it("IA: entrada com campo extra além de sem_bruto continua reprovando (formato fechado)", () => {
    const m = lockEscritoAMao("ia", { ...entradaSemBruto, motivo: "x" }, "a.json");
    expect(() => lerLock("ia", m.caminhoLock)).toThrow(/fora do formato/);
  });

  it("--origem pula a entrada sem bruto (não há o que reconsultar) e sai 0", async () => {
    const pastaOrigens = pasta();
    registrarOrigem(pastaOrigens);
    const d = montarDerivados({ "a.json": "a" });
    const m = montarIaSemBruto({ "t.yaml": "t" });
    travar("ia", {
      pasta: m.dirArquivos,
      caminhoLock: m.caminhoLock,
      metadados: metadadosSemBruto("textos-ia-mapa", m.dirArquivos),
    });
    const r = await verificarMapa({
      origem: true,
      pastaOrigens,
      obter: async () => bytes(BRUTO),
      pastaDerivados: d.dirArquivos,
      caminhoLockDerivados: d.caminhoLock,
      pastaIa: m.dirArquivos,
      caminhoLockIa: m.caminhoLock,
    });
    expect(r.codigo).toBe(0);
    expect(r.linhas.some((l) => l.includes("OK origem (o alvo ia não referencia origem)"))).toBe(
      true,
    );
  });
});
