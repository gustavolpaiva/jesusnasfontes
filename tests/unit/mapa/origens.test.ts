import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ErroChecksum, sha256 } from "../../../scripts/ingest/fontes";
import { baixarOrigem, obterComTeto } from "../../../scripts/mapa/baixar";
import { ErroOrigem, fixarSha256, lerOrigem, lerOrigens } from "../../../scripts/mapa/origens";

const bytes = (s: string) => new TextEncoder().encode(s);

const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});
const pasta = () => {
  const d = mkdtempSync(path.join(tmpdir(), "jnf-mapa-origens-"));
  temporarios.push(d);
  return d;
};

/**
 * Registro de exemplo com comentários: `fixarSha256` e `baixarOrigem --fixar` têm de preservar tudo o que
 * não é o valor do sha256 (o comentário da linha incluído).
 */
const YAML_EXEMPLO = `# Registro da origem (FUND-03, D-07). O sha256 só é gravado por "pnpm mapa:baixar --fixar".
id: exemplo
nome: Conjunto de exemplo
versao: 2026-11-29
arquivos:
  # o arquivo principal do conjunto
  - nome: dados.txt
    url: https://exemplo.org/dados.txt
    sha256: null # vira o hash na primeira leitura
    limite_bytes: 4096
    zip_entrada: dados.txt
licenca:
  nome: CC BY 4.0
  url: https://exemplo.org/licenca
  trecho_lido: Salvo indicação em contrário, o conteúdo é licenciado sob CC BY 4.0.
  lida_em: 2026-11-29
`;

const registrar = (dir: string, yaml: string, id = "exemplo") => {
  const caminho = path.join(dir, `${id}.yaml`);
  writeFileSync(caminho, yaml);
  return caminho;
};

const SHA = sha256(bytes("conteúdo do conjunto"));

describe("lerOrigem (contrato do registro data/mapa-origens/<id>.yaml)", () => {
  it("lê a origem válida, com sha256 ainda nulo antes de fixar", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO);
    const origem = lerOrigem("exemplo", dir);
    expect(origem.id).toBe("exemplo");
    expect(origem.nome).toBe("Conjunto de exemplo");
    expect(origem.arquivos[0]?.nome).toBe("dados.txt");
    expect(origem.arquivos[0]?.sha256).toBeNull();
    expect(origem.arquivos[0]?.limite_bytes).toBe(4096);
    expect(origem.arquivos[0]?.zip_entrada).toBe("dados.txt");
    expect(origem.licenca.trecho_lido).toContain("CC BY 4.0");
    expect(origem.licenca.lida_em).toBe("2026-11-29");
  });

  it("origem fora do registro reprova", () => {
    const dir = pasta();
    expect(() => lerOrigem("outro", dir)).toThrow(ErroOrigem);
  });

  it("id dentro do arquivo difere do nome do arquivo reprova", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO, "arquivo");
    expect(() => lerOrigem("arquivo", dir)).toThrow(/difere do nome do arquivo/);
  });

  it("campo desconhecido reprova em qualquer nível (strictObject)", () => {
    const dir = pasta();
    registrar(dir, `${YAML_EXEMPLO}extra: 1\n`);
    expect(() => lerOrigem("exemplo", dir)).toThrow(/extra/);
    const dirArquivo = pasta();
    registrar(
      dirArquivo,
      YAML_EXEMPLO.replace("limite_bytes: 4096", "limite_bytes: 4096\n    desco: 1"),
    );
    expect(() => lerOrigem("exemplo", dirArquivo)).toThrow(/desco/);
    const dirLicenca = pasta();
    registrar(
      dirLicenca,
      YAML_EXEMPLO.replace("lida_em: 2026-11-29", "lida_em: 2026-11-29\n  desco: 1"),
    );
    expect(() => lerOrigem("exemplo", dirLicenca)).toThrow(/desco/);
  });

  it("sha256 é hex de 64 ou nulo; outro valor reprova", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    expect(lerOrigem("exemplo", dir).arquivos[0]?.sha256).toBe(SHA);
    const dirLixo = pasta();
    registrar(dirLixo, YAML_EXEMPLO.replace("sha256: null", "sha256: abc"));
    expect(() => lerOrigem("exemplo", dirLixo)).toThrow(/sha256/);
  });

  it("url fora de https reprova", () => {
    const dir = pasta();
    registrar(
      dir,
      YAML_EXEMPLO.replace("https://exemplo.org/dados.txt", "http://exemplo.org/dados.txt"),
    );
    expect(() => lerOrigem("exemplo", dir)).toThrow(/https/);
  });

  it("nome de arquivo com separador de caminho ou .. reprova", () => {
    const dirPonto = pasta();
    registrar(dirPonto, YAML_EXEMPLO.replace("nome: dados.txt", "nome: ../dados.txt"));
    expect(() => lerOrigem("exemplo", dirPonto)).toThrow(/nome/);
    const dirBarra = pasta();
    registrar(dirBarra, YAML_EXEMPLO.replace("nome: dados.txt", "nome: a/b.txt"));
    expect(() => lerOrigem("exemplo", dirBarra)).toThrow(/nome/);
  });

  it("versao é commit (hex de 7 a 40) ou data; outra coisa reprova", () => {
    const comVersao = (v: string) => {
      const d = pasta();
      registrar(d, YAML_EXEMPLO.replace("versao: 2026-11-29", `versao: ${v}`));
      return () => lerOrigem("exemplo", d);
    };
    expect(comVersao("4886c5adb73e2237463cc35d3e97cb4a8614fabd")).not.toThrow();
    expect(comVersao("4886c5a")).not.toThrow();
    expect(comVersao("2026-11-29")).not.toThrow();
    expect(comVersao("v2")).toThrow(/versao/);
  });

  it("limite_bytes zero ou acima do teto reprova", () => {
    const dirZero = pasta();
    registrar(dirZero, YAML_EXEMPLO.replace("limite_bytes: 4096", "limite_bytes: 0"));
    expect(() => lerOrigem("exemplo", dirZero)).toThrow(/limite_bytes/);
    const dirTeto = pasta();
    registrar(dirTeto, YAML_EXEMPLO.replace("limite_bytes: 4096", "limite_bytes: 999999999"));
    expect(() => lerOrigem("exemplo", dirTeto)).toThrow(/limite_bytes/);
  });

  it("nome de arquivo repetido no conjunto reprova", () => {
    const dir = pasta();
    registrar(
      dir,
      YAML_EXEMPLO.replace(
        "zip_entrada: dados.txt",
        "zip_entrada: dados.txt\n  - nome: dados.txt\n    url: https://exemplo.org/dados.txt\n    sha256: null\n    limite_bytes: 4096",
      ),
    );
    expect(() => lerOrigem("exemplo", dir)).toThrow(/repetido/);
  });

  it("lida_em fora de AAAA-MM-DD e trecho_lido vazio reprovam", () => {
    const dirData = pasta();
    registrar(dirData, YAML_EXEMPLO.replace("lida_em: 2026-11-29", "lida_em: 29/11/2026"));
    expect(() => lerOrigem("exemplo", dirData)).toThrow(/lida_em/);
    const dirTrecho = pasta();
    registrar(
      dirTrecho,
      YAML_EXEMPLO.replace(
        "trecho_lido: Salvo indicação em contrário, o conteúdo é licenciado sob CC BY 4.0.",
        'trecho_lido: ""',
      ),
    );
    expect(() => lerOrigem("exemplo", dirTrecho)).toThrow(/trecho_lido/);
  });
});

describe("lerOrigens", () => {
  it("lê todas as origens da pasta, uma por arquivo", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO);
    registrar(dir, YAML_EXEMPLO.replace(/exemplo/g, "outro"), "outro");
    const origens = lerOrigens(dir);
    expect(Object.keys(origens).sort()).toEqual(["exemplo", "outro"]);
  });

  it("pasta de origens ausente reprova", () => {
    expect(() => lerOrigens(path.join(tmpdir(), "jnf-nao-existe"))).toThrow(ErroOrigem);
  });
});

describe("fixarSha256", () => {
  it("grava o hash no lugar do null e preserva comentários e o resto do arquivo", () => {
    const dir = pasta();
    const caminho = registrar(dir, YAML_EXEMPLO);
    fixarSha256("exemplo", [{ nome: "dados.txt", sha256: SHA }], dir);
    expect(readFileSync(caminho, "utf8")).toBe(
      YAML_EXEMPLO.replace("sha256: null #", `sha256: ${SHA} #`),
    );
    expect(lerOrigem("exemplo", dir).arquivos[0]?.sha256).toBe(SHA);
  });

  it("recusa trocar um hash já gravado", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    expect(() =>
      fixarSha256("exemplo", [{ nome: "dados.txt", sha256: sha256(bytes("outro")) }], dir),
    ).toThrow(/--fixar não troca/);
  });

  it("hash igual é idempotente", () => {
    const dir = pasta();
    const caminho = registrar(dir, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    fixarSha256("exemplo", [{ nome: "dados.txt", sha256: SHA }], dir);
    expect(readFileSync(caminho, "utf8")).toContain(SHA);
  });

  it("arquivo fora do registro reprova", () => {
    const dir = pasta();
    registrar(dir, YAML_EXEMPLO);
    expect(() => fixarSha256("exemplo", [{ nome: "nao-tem.txt", sha256: SHA }], dir)).toThrow(
      /fora do registro/,
    );
  });
});

describe("baixarOrigem", () => {
  it("sha256 diferente do registrado lança ErroChecksum e não grava nada em disco", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    const dirBruto = pasta();
    await expect(
      baixarOrigem("exemplo", {
        fixar: false,
        pastaOrigens: dirOrigens,
        pastaBruto: dirBruto,
        obter: async () => bytes("adulterado"),
      }),
    ).rejects.toBeInstanceOf(ErroChecksum);
    expect(existsSync(path.join(dirBruto, "exemplo", "dados.txt"))).toBe(false);
  });

  it("sem sha256 registrado e sem --fixar reprova com o comando e não grava nada", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO);
    const dirBruto = pasta();
    await expect(
      baixarOrigem("exemplo", {
        fixar: false,
        pastaOrigens: dirOrigens,
        pastaBruto: dirBruto,
        obter: async () => bytes("conteúdo do conjunto"),
      }),
    ).rejects.toThrow(/rode mapa:baixar --fixar/);
    expect(existsSync(path.join(dirBruto, "exemplo", "dados.txt"))).toBe(false);
  });

  it("--fixar baixa, grava o bruto e grava o sha256 no registro", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO);
    const dirBruto = pasta();
    const r = await baixarOrigem("exemplo", {
      fixar: true,
      pastaOrigens: dirOrigens,
      pastaBruto: dirBruto,
      obter: async () => bytes("conteúdo do conjunto"),
    });
    expect(r.resultados).toHaveLength(1);
    expect(r.resultados[0]?.fixado).toBe(true);
    expect(r.resultados[0]?.sha256).toBe(SHA);
    expect(r.resultados[0]?.bytes).toBe(bytes("conteúdo do conjunto").byteLength);
    expect(readFileSync(path.join(dirBruto, "exemplo", "dados.txt"), "utf8")).toBe(
      "conteúdo do conjunto",
    );
    expect(lerOrigem("exemplo", dirOrigens).arquivos[0]?.sha256).toBe(SHA);
  });

  it("--fixar recusa trocar um hash já gravado", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    const dirBruto = pasta();
    await expect(
      baixarOrigem("exemplo", {
        fixar: true,
        pastaOrigens: dirOrigens,
        pastaBruto: dirBruto,
        obter: async () => bytes("diferente"),
      }),
    ).rejects.toBeInstanceOf(ErroChecksum);
  });

  it("download acima do limite_bytes reprova sem gravar nada", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO);
    const dirBruto = pasta();
    const obter = obterComTeto(
      4096,
      (async () => new Response(bytes("x".repeat(4097)))) as typeof fetch,
    );
    await expect(
      baixarOrigem("exemplo", {
        fixar: true,
        pastaOrigens: dirOrigens,
        pastaBruto: dirBruto,
        obter,
      }),
    ).rejects.toThrow(/acima do teto/);
    expect(existsSync(path.join(dirBruto, "exemplo", "dados.txt"))).toBe(false);
  });

  it("bruto em cache com o hash igual evita novo download", async () => {
    const dirOrigens = pasta();
    registrar(dirOrigens, YAML_EXEMPLO.replace("sha256: null", `sha256: ${SHA}`));
    const dirBruto = pasta();
    let chamadas = 0;
    const obter = async () => {
      chamadas++;
      return bytes("conteúdo do conjunto");
    };
    await baixarOrigem("exemplo", {
      fixar: false,
      pastaOrigens: dirOrigens,
      pastaBruto: dirBruto,
      obter,
    });
    await baixarOrigem("exemplo", {
      fixar: false,
      pastaOrigens: dirOrigens,
      pastaBruto: dirBruto,
      obter,
    });
    expect(chamadas).toBe(1);
  });
});

describe("obterComTeto", () => {
  it("content-length anunciado acima do teto reprova sem ler o corpo", async () => {
    const resposta = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "999999" }),
      body: null,
    } as unknown as Response;
    const obter = obterComTeto(4096, (async () => resposta) as unknown as typeof fetch);
    await expect(obter("https://exemplo.org/x")).rejects.toThrow(/acima do teto/);
  });

  it("corpo que passa do teto no meio do fluxo reprova e cancela a leitura", async () => {
    const resposta = new Response(bytes("x".repeat(8192)));
    const obter = obterComTeto(4096, (async () => resposta) as unknown as typeof fetch);
    await expect(obter("https://exemplo.org/x")).rejects.toThrow(/acima do teto/);
  });

  it("dentro do teto devolve os bytes baixados", async () => {
    const resposta = new Response(bytes("ok"));
    const obter = obterComTeto(4096, (async () => resposta) as unknown as typeof fetch);
    expect(new TextDecoder().decode(await obter("https://exemplo.org/x"))).toBe("ok");
  });
});
