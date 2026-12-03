import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exigirAutorizacaoDeSpike,
  MAX_PERGUNTAS_POR_EXECUCAO,
  MODELOS_CANDIDATOS,
  MOTIVOS_DE_RECUSA,
  NOME_DA_VARIAVEL_DO_TOKEN,
} from "../../../scripts/assistente/guarda-do-token";

// Plano 04-37a (ASST-13, D-37, G10): o portao unico dos scripts de medicao que podem tocar o provedor real.
// Todo valor de token aqui e um canario fixo e ficticio.
const TOKEN = "sentinela-um-sentinela-um-sentinela-um";
const OUTRO_TOKEN = "sentinela-dois-sentinela-dois-sentinela-dois";
const URL_FICTICIA = "http://127.0.0.1:41234/client/v4/accounts/conta-de-teste/ai/v1";
const MODELO = "@cf/zai-org/glm-4.7-flash";
const COM_TOKEN = { CLOUDFLARE_API_TOKEN: TOKEN } as const;
const SEM_TOKEN = {} as const;

const autorizar = (
  ambiente: Readonly<Record<string, string | undefined>>,
  argumentos: readonly string[],
) => exigirAutorizacaoDeSpike({ ambiente, argumentos });

function recusa(r: ReturnType<typeof autorizar>): string {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("esperava recusa");
  expect(r.codigo).toBe(2);
  return r.motivo;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("constantes", () => {
  it("o nome da variavel e o teto de perguntas sao os do plano", () => {
    expect(NOME_DA_VARIAVEL_DO_TOKEN).toBe("CLOUDFLARE_API_TOKEN");
    expect(MAX_PERGUNTAS_POR_EXECUCAO).toBe(10);
  });

  it("a lista fechada de candidatos e exatamente a da pesquisa", () => {
    expect([...MODELOS_CANDIDATOS]).toEqual([
      "@cf/zai-org/glm-4.7-flash",
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/mistralai/mistral-small-3.1-24b-instruct",
    ]);
  });
});

describe("sem token e sem fictício: bloqueado pelo dono, sem rede", () => {
  it("sai 2 com 'BLOQUEADO PELO DONO: token da Cloudflare'", () => {
    const motivo = recusa(autorizar(SEM_TOKEN, []));
    expect(motivo).toContain("BLOQUEADO PELO DONO: token da Cloudflare");
    expect(motivo).toBe(MOTIVOS_DE_RECUSA.semToken);
  });

  it("com a confirmacao mas sem token continua bloqueado pelo dono", () => {
    expect(recusa(autorizar(SEM_TOKEN, ["--confirmo-token-real"]))).toBe(
      MOTIVOS_DE_RECUSA.semToken,
    );
  });

  it("token vazio, so de espacos, indefinido ou herdado do prototipo conta como ausente", () => {
    for (const ambiente of [
      { CLOUDFLARE_API_TOKEN: "" },
      { CLOUDFLARE_API_TOKEN: "   \t" },
      { CLOUDFLARE_API_TOKEN: undefined },
      Object.create({ CLOUDFLARE_API_TOKEN: TOKEN }) as Record<string, string>,
    ]) {
      expect(recusa(autorizar(ambiente, ["--confirmo-token-real"]))).toBe(
        MOTIVOS_DE_RECUSA.semToken,
      );
    }
  });

  it("outra variavel com cara de token nao vale", () => {
    expect(
      recusa(
        autorizar({ CLOUDFLARE_TOKEN: TOKEN, CF_API_TOKEN: TOKEN }, ["--confirmo-token-real"]),
      ),
    ).toBe(MOTIVOS_DE_RECUSA.semToken);
  });

  it("nao toca a rede (fetch nunca e chamado)", () => {
    const espiao = vi.spyOn(globalThis, "fetch");
    autorizar(SEM_TOKEN, []);
    autorizar(COM_TOKEN, ["--confirmo-token-real"]);
    autorizar(SEM_TOKEN, ["--contra-ficticia", URL_FICTICIA]);
    expect(espiao).not.toHaveBeenCalled();
  });
});

describe("com token: so com --confirmo-token-real", () => {
  it("sem a flag recusa explicando a flag", () => {
    const motivo = recusa(autorizar(COM_TOKEN, []));
    expect(motivo).toBe(MOTIVOS_DE_RECUSA.semConfirmacao);
    expect(motivo).toContain("--confirmo-token-real");
  });

  it("com a flag libera o modo real (controle positivo)", () => {
    const r = autorizar(COM_TOKEN, ["--confirmo-token-real"]);
    expect(r).toMatchObject({ ok: true, modo: "real", maxPerguntas: 10 });
  });

  it("a flag com valor (--confirmo-token-real=1) nao vale", () => {
    expect(recusa(autorizar(COM_TOKEN, ["--confirmo-token-real=1"]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
  });

  it("nome parecido da flag nao vale e nao passa em silencio", () => {
    for (const quase of ["--confirmo", "--Confirmo-Token-Real", "--confirmoTokenReal"]) {
      expect(recusa(autorizar(COM_TOKEN, [quase]))).toBe(MOTIVOS_DE_RECUSA.argumentos);
    }
  });
});

describe("--contra-ficticia: so loopback, nunca com o token real", () => {
  it("aceita loopback sem token (controle positivo)", () => {
    for (const url of [
      URL_FICTICIA,
      "http://localhost:8080/v1",
      "http://[::1]:8080/v1",
      "http://127.0.0.1:1",
    ]) {
      const r = autorizar(SEM_TOKEN, ["--contra-ficticia", url]);
      expect(r, url).toMatchObject({ ok: true, modo: "ficticio", urlFicticia: url });
    }
  });

  it("aceita tambem a forma --contra-ficticia=<url>", () => {
    expect(autorizar(SEM_TOKEN, [`--contra-ficticia=${URL_FICTICIA}`])).toMatchObject({
      ok: true,
      modo: "ficticio",
    });
  });

  it("mesmo com o token no ambiente, o fictício vale e e fictício (nao vira real)", () => {
    expect(autorizar(COM_TOKEN, ["--contra-ficticia", URL_FICTICIA])).toMatchObject({
      ok: true,
      modo: "ficticio",
    });
  });

  it("recusa qualquer URL fora do loopback, inclusive a da Cloudflare real e a https", () => {
    for (const url of [
      "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1",
      "https://localhost:8080/v1",
      "https://127.0.0.1:8080/v1",
      "http://exemplo.com/v1",
      "http://127.0.0.1.exemplo.com/v1",
      "http://localhost.exemplo.com/v1",
      "http://usuario@127.0.0.1:8080/v1",
      "http://127.0.0.1:8080/v1?x=1",
      "http://127.0.0.1:8080/{CLOUDFLARE_API_TOKEN}/v1",
      "http://127.0.0.1:8080/{CLOUDFLARE_ACCOUNT_ID}/v1",
      "http://127.0.0.1:8080/%31",
      "HTTP://127.0.0.1:8080/v1",
      "ftp://127.0.0.1/v1",
      "127.0.0.1:8080",
      "",
      "http://127.0.0.1:8080/v1 ",
      " http://127.0.0.1:8080/v1",
    ]) {
      expect(recusa(autorizar(SEM_TOKEN, ["--contra-ficticia", url])), url).toBe(
        MOTIVOS_DE_RECUSA.ficticiaInvalida,
      );
      // com o token no ambiente tambem: o token real nao pode ir a destino fora do loopback sem a flag
      expect(recusa(autorizar(COM_TOKEN, ["--contra-ficticia", url])), url).toBe(
        MOTIVOS_DE_RECUSA.ficticiaInvalida,
      );
    }
  });

  it("sem valor recusa (a flag seguinte nao e engolida como URL)", () => {
    expect(recusa(autorizar(SEM_TOKEN, ["--contra-ficticia"]))).toBe(MOTIVOS_DE_RECUSA.argumentos);
    expect(recusa(autorizar(COM_TOKEN, ["--contra-ficticia", "--confirmo-token-real"]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
  });

  it("NUNCA junto com --confirmo-token-real, com ou sem token, em qualquer ordem", () => {
    for (const ambiente of [SEM_TOKEN, COM_TOKEN]) {
      for (const args of [
        ["--contra-ficticia", URL_FICTICIA, "--confirmo-token-real"],
        ["--confirmo-token-real", "--contra-ficticia", URL_FICTICIA],
      ]) {
        expect(recusa(autorizar(ambiente, args))).toBe(MOTIVOS_DE_RECUSA.ficticiaComConfirmacao);
      }
    }
  });

  it("duas URLs na mesma linha recusam (qual valeria?)", () => {
    expect(
      recusa(
        autorizar(SEM_TOKEN, [
          "--contra-ficticia",
          URL_FICTICIA,
          "--contra-ficticia",
          "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1",
        ]),
      ),
    ).toBe(MOTIVOS_DE_RECUSA.argumentos);
  });
});

describe("--max-perguntas: 1 a 10", () => {
  const base = ["--confirmo-token-real"];

  it("padrao e 10; aceita de 1 a 10 (controle positivo nas bordas)", () => {
    expect(autorizar(COM_TOKEN, base)).toMatchObject({ ok: true, maxPerguntas: 10 });
    for (let n = 1; n <= 10; n++) {
      expect(autorizar(COM_TOKEN, [...base, "--max-perguntas", String(n)])).toMatchObject({
        ok: true,
        maxPerguntas: n,
      });
    }
    expect(autorizar(COM_TOKEN, [...base, "--max-perguntas=7"])).toMatchObject({
      ok: true,
      maxPerguntas: 7,
    });
  });

  it("recusa 0, 11, negativo, decimal, notacao, zero a esquerda, vazio e texto", () => {
    for (const valor of [
      "0",
      "11",
      "100",
      "-1",
      "1.5",
      "1e1",
      "010",
      "+5",
      " 5",
      "5 ",
      "0x5",
      "",
      "dez",
      "NaN",
      "Infinity",
      "9999999999999999999",
    ]) {
      expect(recusa(autorizar(COM_TOKEN, [...base, `--max-perguntas=${valor}`])), valor).toBe(
        MOTIVOS_DE_RECUSA.perguntas,
      );
    }
    expect(recusa(autorizar(COM_TOKEN, [...base, "--max-perguntas", "11"]))).toBe(
      MOTIVOS_DE_RECUSA.perguntas,
    );
  });

  it("sem valor, valor que e outra flag ou repetido recusa", () => {
    expect(recusa(autorizar(COM_TOKEN, [...base, "--max-perguntas"]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
    expect(recusa(autorizar(COM_TOKEN, [...base, "--max-perguntas", "--modelo", MODELO]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
    expect(
      recusa(autorizar(COM_TOKEN, [...base, "--max-perguntas", "5", "--max-perguntas", "50"])),
    ).toBe(MOTIVOS_DE_RECUSA.argumentos);
  });

  it("vale tambem no modo fictício", () => {
    expect(
      recusa(autorizar(SEM_TOKEN, ["--contra-ficticia", URL_FICTICIA, "--max-perguntas=11"])),
    ).toBe(MOTIVOS_DE_RECUSA.perguntas);
  });
});

describe("--modelo: so a lista fechada", () => {
  const base = ["--confirmo-token-real"];

  it("aceita cada candidato e devolve o modelo lido", () => {
    for (const modelo of MODELOS_CANDIDATOS) {
      expect(autorizar(COM_TOKEN, [...base, "--modelo", modelo])).toMatchObject({
        ok: true,
        modelo,
      });
      expect(autorizar(COM_TOKEN, [...base, `--modelo=${modelo}`])).toMatchObject({
        ok: true,
        modelo,
      });
    }
  });

  it("sem --modelo o modelo vem nulo (o script decide por todos os candidatos)", () => {
    expect(autorizar(COM_TOKEN, base)).toMatchObject({ ok: true, modelo: null });
  });

  it("recusa modelo fora da lista, prefixo, caixa, espaco, o aposentado e o vazio", () => {
    for (const modelo of [
      "@cf/qwen/qwen3-30b-a3b-fp8",
      "@cf/zai-org/glm-4.7-flash ",
      "@cf/zai-org/GLM-4.7-flash",
      "@cf/zai-org/glm-4.7",
      "@cf/zai-org/glm-4.7-flash-x",
      "glm-4.7-flash",
      "@cf/baai/bge-m3",
      "",
      "*",
    ]) {
      expect(recusa(autorizar(COM_TOKEN, [...base, `--modelo=${modelo}`])), modelo).toBe(
        MOTIVOS_DE_RECUSA.modelo,
      );
    }
  });

  it("a recusa nao repete o valor recebido (nem o nome do modelo inventado)", () => {
    const motivo = recusa(autorizar(COM_TOKEN, [...base, "--modelo", "CANARIO-modelo-inventado"]));
    expect(motivo).not.toContain("CANARIO-modelo-inventado");
  });

  it("modelo repetido recusa", () => {
    expect(
      recusa(
        autorizar(COM_TOKEN, [...base, "--modelo", MODELO, "--modelo", MODELOS_CANDIDATOS[1]]),
      ),
    ).toBe(MOTIVOS_DE_RECUSA.argumentos);
  });

  it("vale tambem no modo fictício", () => {
    expect(
      recusa(autorizar(SEM_TOKEN, ["--contra-ficticia", URL_FICTICIA, "--modelo", "outro"])),
    ).toBe(MOTIVOS_DE_RECUSA.modelo);
  });
});

describe("--grupo reservado: recusado em qualquer spike", () => {
  it("recusa o reservado nos dois modos e em qualquer forma", () => {
    for (const [ambiente, extra] of [
      [COM_TOKEN, ["--confirmo-token-real"]],
      [SEM_TOKEN, ["--contra-ficticia", URL_FICTICIA]],
    ] as const) {
      for (const forma of [
        ["--grupo", "reservado"],
        ["--grupo=reservado"],
        ["--grupo", "Reservado"],
        ["--grupo", "RESERVADO"],
        ["--grupo", " reservado"],
      ]) {
        expect(recusa(autorizar(ambiente, [...extra, ...forma])), forma.join(" ")).toBe(
          MOTIVOS_DE_RECUSA.grupoReservado,
        );
      }
    }
  });

  it("recusa o reservado mesmo repetido depois do aberto, e qualquer grupo desconhecido", () => {
    const base = ["--confirmo-token-real"];
    expect(
      recusa(autorizar(COM_TOKEN, [...base, "--grupo", "aberto", "--grupo", "reservado"])),
    ).toBe(MOTIVOS_DE_RECUSA.argumentos);
    for (const grupo of ["tudo", "", "abertos", "aberto,reservado", "*"]) {
      expect(recusa(autorizar(COM_TOKEN, [...base, `--grupo=${grupo}`])), grupo).toBe(
        MOTIVOS_DE_RECUSA.argumentos,
      );
    }
  });

  it("a recusa do reservado vale sem token e sem fictício tambem (nenhum caminho o libera)", () => {
    expect(recusa(autorizar(SEM_TOKEN, ["--grupo", "reservado"]))).toBe(
      MOTIVOS_DE_RECUSA.grupoReservado,
    );
    expect(recusa(autorizar(SEM_TOKEN, ["--grupo=reservado", "--confirmo-token-real"]))).toBe(
      MOTIVOS_DE_RECUSA.grupoReservado,
    );
  });

  it("o grupo aberto passa e e devolvido (controle positivo)", () => {
    expect(autorizar(COM_TOKEN, ["--confirmo-token-real", "--grupo", "aberto"])).toMatchObject({
      ok: true,
      grupo: "aberto",
    });
    expect(autorizar(COM_TOKEN, ["--confirmo-token-real"])).toMatchObject({ grupo: null });
  });

  it("sem valor recusa (a flag seguinte nao e o grupo)", () => {
    expect(recusa(autorizar(COM_TOKEN, ["--confirmo-token-real", "--grupo"]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
    expect(recusa(autorizar(COM_TOKEN, ["--grupo", "--confirmo-token-real"]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
  });
});

describe("argumentos proprios do script passam; nome quase igual aos da guarda nao", () => {
  it("flags e valores de outros scripts (--fatia, --somar) nao atrapalham", () => {
    expect(
      autorizar(COM_TOKEN, [
        "--confirmo-token-real",
        "--fatia",
        "1-5",
        "--somar",
        "a.json",
        "b.json",
      ]),
    ).toMatchObject({ ok: true, modo: "real" });
  });

  it("nome com a mesma forma normalizada, prefixo ou extensao de um nome da guarda recusa", () => {
    for (const quase of [
      "--Grupo=reservado",
      "--grupos=reservado",
      "--maxPerguntas=99",
      "--max_perguntas=99",
      "--max-perg=99",
      "--model=x",
      "--modelo-extra=x",
      "--contra=http://exemplo.com",
      "--g=reservado",
    ]) {
      expect(recusa(autorizar(COM_TOKEN, ["--confirmo-token-real", quase])), quase).toBe(
        MOTIVOS_DE_RECUSA.argumentos,
      );
    }
  });

  it("argumento que nao e texto recusa em vez de quebrar", () => {
    expect(recusa(autorizar(COM_TOKEN, ["--confirmo-token-real", 5 as unknown as string]))).toBe(
      MOTIVOS_DE_RECUSA.argumentos,
    );
    expect(
      recusa(
        exigirAutorizacaoDeSpike({
          ambiente: COM_TOKEN,
          argumentos: "--confirmo-token-real" as unknown as string[],
        }),
      ),
    ).toBe(MOTIVOS_DE_RECUSA.argumentos);
  });
});

describe("o valor do token nunca aparece (canario) e a decisao e pura", () => {
  const CASOS: ReadonlyArray<readonly string[]> = [
    [],
    ["--confirmo-token-real"],
    ["--confirmo-token-real", "--max-perguntas", "11"],
    ["--confirmo-token-real", "--modelo", "outro"],
    ["--confirmo-token-real", "--grupo", "reservado"],
    ["--confirmo-token-real", "--grupo", "aberto", "--modelo", MODELO, "--max-perguntas", "3"],
    ["--contra-ficticia", URL_FICTICIA],
    ["--contra-ficticia", "https://api.cloudflare.com/x"],
    ["--contra-ficticia", URL_FICTICIA, "--confirmo-token-real"],
    ["--confirmo-token-real=1"],
  ];

  it("nenhum resultado, em nenhum ramo, contem o valor do token", () => {
    for (const args of CASOS) {
      for (const valor of [TOKEN, OUTRO_TOKEN]) {
        const r = autorizar({ CLOUDFLARE_API_TOKEN: valor }, args);
        expect(JSON.stringify(r), args.join(" ")).not.toContain(valor);
      }
    }
  });

  it("a mensagem de recusa e a mesma com qualquer valor de token e com token ausente quando o motivo nao e o token", () => {
    for (const args of CASOS) {
      const a = autorizar({ CLOUDFLARE_API_TOKEN: TOKEN }, args);
      const b = autorizar({ CLOUDFLARE_API_TOKEN: OUTRO_TOKEN }, args);
      expect(a).toEqual(b);
    }
  });

  it("o valor do token passado como argumento nao e repetido na recusa", () => {
    for (const args of [
      ["--confirmo-token-real", "--modelo", TOKEN],
      ["--confirmo-token-real", `--max-perguntas=${TOKEN}`],
      ["--confirmo-token-real", `--grupo=${TOKEN}`],
      ["--contra-ficticia", TOKEN],
      [`--${TOKEN}`],
    ]) {
      const r = autorizar(COM_TOKEN, args);
      expect(JSON.stringify(r)).not.toContain(TOKEN);
    }
  });

  it("os motivos sao constantes: cada recusa devolve exatamente um da lista fixa", () => {
    const fixos = new Set<string>(Object.values(MOTIVOS_DE_RECUSA));
    for (const args of CASOS) {
      for (const ambiente of [SEM_TOKEN, COM_TOKEN]) {
        const r = autorizar(ambiente, args);
        if (!r.ok) expect(fixos.has(r.motivo)).toBe(true);
      }
    }
    for (const motivo of fixos) expect(motivo).not.toContain(TOKEN);
  });

  it("nao imprime nada (console e stdout/stderr) nem muta as entradas", () => {
    const saidas = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "warn"),
      vi.spyOn(process.stdout, "write"),
      vi.spyOn(process.stderr, "write"),
    ];
    const ambiente = Object.freeze({ CLOUDFLARE_API_TOKEN: TOKEN });
    for (const args of CASOS) {
      const congelado = Object.freeze([...args]);
      autorizar(ambiente, congelado);
      expect(congelado).toEqual(args);
    }
    for (const s of saidas) expect(s).not.toHaveBeenCalled();
  });

  it("e determinista: a mesma entrada da a mesma saida, e o relogio nao e lido", () => {
    const relogio = vi.spyOn(Date, "now");
    for (const args of CASOS) {
      expect(autorizar(COM_TOKEN, args)).toEqual(autorizar(COM_TOKEN, args));
    }
    expect(relogio).not.toHaveBeenCalled();
  });

  it("so a variavel do token e consultada no ambiente (nenhuma varredura das outras)", () => {
    const lidas: string[] = [];
    const ambiente = new Proxy(
      { CLOUDFLARE_API_TOKEN: TOKEN, SEGREDO_ALHEIO: "valor-alheio" } as Record<string, string>,
      {
        get(alvo, chave) {
          lidas.push(String(chave));
          return Reflect.get(alvo, chave);
        },
        ownKeys() {
          throw new Error("a guarda nao pode varrer o ambiente");
        },
      },
    );
    autorizar(ambiente, ["--confirmo-token-real"]);
    expect(lidas.every((c) => c === "CLOUDFLARE_API_TOKEN")).toBe(true);
  });
});
