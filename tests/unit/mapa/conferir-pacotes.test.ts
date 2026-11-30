import { describe, expect, it } from "vitest";
import {
  type Consulta,
  conferirInstalado,
  conferirPacote,
  executar,
  PACOTES_ESPERADOS,
} from "../../../scripts/mapa/conferir-pacotes";

// Portão de legitimidade dos pacotes novos da Fase 3 (plano 03-01; T-03-01, T-03-SC; D-38). O `npm view` é
// sempre injetado: nenhum teste toca a rede. Cada regra tem controle positivo (o caso bom confere) e negativo
// (o caso ruim reprova nomeando o pacote e a regra).

const SIGMA = PACOTES_ESPERADOS.find((p) => p.nome === "sigma");
const GRAPHOLOGY = PACOTES_ESPERADOS.find((p) => p.nome === "graphology");
const FFLATE = PACOTES_ESPERADOS.find((p) => p.nome === "fflate");
const TYPES = PACOTES_ESPERADOS.find((p) => p.nome === "graphology-types");
if (!SIGMA || !GRAPHOLOGY || !FFLATE || !TYPES) throw new Error("tabela de pacotes incompleta");

// Registro falso que reproduz o que o `npm view <pacote>@<versão> --json` devolve, derivado da tabela esperada.
function registroBom(
  p: (typeof PACOTES_ESPERADOS)[number],
  sobrescrever: Record<string, unknown> = {},
): Record<string, unknown> {
  const scripts: Record<string, string> = { test: "vitest run", prepublishOnly: "cp x y" };
  for (const [nome, comando] of Object.entries(p.lifecycleRevisado)) scripts[nome] = comando;
  return {
    name: p.nome,
    version: p.versao,
    dist: {
      integrity: p.integrity,
      tarball: `https://registry.npmjs.org/${p.nome}/-/${p.nome}-${p.versao}.tgz`,
    },
    repository: { type: "git", url: `git+https://${p.repositorio}.git` },
    maintainers: p.mantenedores.map((m) => `${m} <${m}@example.invalid>`),
    scripts,
    ...sobrescrever,
  };
}

const regras = (r: ReturnType<typeof conferirPacote>) => r.falhas.map((f) => f.regra);

describe("conferirPacote: ramo confere", () => {
  it("aceita o registro bom de cada um dos quatro pacotes", () => {
    for (const p of PACOTES_ESPERADOS) {
      const r = conferirPacote(p, registroBom(p));
      expect(r.falhas, p.nome).toEqual([]);
      expect(r.indeterminado, p.nome).toBe(false);
    }
  });

  it("sigma: o integrity esperado é o da pesquisa", () => {
    expect(SIGMA.integrity).toBe(
      "sha512-3yD7On7NLHGMkBcG2fyhIECxkliqZ+lVcTBS1Lfm/qnndQVGMB+Xp2qL1A/co1qUJAM5bKank3cSrNO5L6J9Zw==",
    );
  });

  it("aceita repositório escrito como string ou como objeto, com ssh ou https", () => {
    expect(
      regras(
        conferirPacote(
          SIGMA,
          registroBom(SIGMA, {
            repository: `git+ssh://${["git", "github.com"].join("\u0040")}/jacomyal/sigma.js.git`,
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      regras(
        conferirPacote(
          SIGMA,
          registroBom(SIGMA, { repository: { url: "https://github.com/jacomyal/sigma.js" } }),
        ),
      ),
    ).toEqual([]);
  });
});

describe("conferirPacote: ramo reprova", () => {
  it("integrity diferente do registrado", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, {
        dist: {
          integrity: "sha512-AAAA",
          tarball: "https://registry.npmjs.org/sigma/-/sigma-4.0.6.tgz",
        },
      }),
    );
    expect(regras(r)).toContain("integrity");
    expect(r.falhas[0]?.pacote).toBe("sigma@4.0.6");
  });

  it("integrity ausente é reprovação, nunca aceite", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { dist: {} })))).toContain("integrity");
  });

  it.each(["preinstall", "install", "postinstall"])("script de instalação %s", (nome) => {
    for (const p of PACOTES_ESPERADOS) {
      const base = registroBom(p) as { scripts: Record<string, string> };
      const r = conferirPacote(p, { ...base, scripts: { ...base.scripts, [nome]: "node x.js" } });
      expect(regras(r), `${p.nome}/${nome}`).toContain("script-de-instalacao");
    }
  });

  it("repositório diferente", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { repository: { url: "git+https://github.com/outro/sigma.js.git" } }),
    );
    expect(regras(r)).toContain("repositorio");
  });

  it("repositório ausente", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { repository: undefined })))).toContain(
      "repositorio",
    );
  });

  it("mantenedor esperado ausente", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { maintainers: ["jacomyal <a@example.invalid>"] }),
    );
    expect(regras(r)).toContain("mantenedores");
  });

  it("versão ou nome diferentes do pedido", () => {
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { version: "4.0.7" })))).toContain(
      "versao",
    );
    expect(regras(conferirPacote(SIGMA, registroBom(SIGMA, { name: "sigmaa" })))).toContain("nome");
  });

  it("tarball fora do registro oficial", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, {
        dist: { integrity: SIGMA.integrity, tarball: "https://example.invalid/sigma.tgz" },
      }),
    );
    expect(regras(r)).toContain("tarball");
  });

  it("a saída nunca traz e-mail de mantenedor", () => {
    const r = conferirPacote(
      SIGMA,
      registroBom(SIGMA, { maintainers: ["fulano <fulano@example.invalid>"] }),
    );
    expect(JSON.stringify(r)).not.toContain("example.invalid");
  });
});

describe("conferirPacote: prepare, prepack e prepublish (D-38)", () => {
  it("graphology@0.26.0 declara prepare: revisado e permitido só para essa versão", () => {
    expect(GRAPHOLOGY.lifecycleRevisado).toHaveProperty("prepare");
    expect(regras(conferirPacote(GRAPHOLOGY, registroBom(GRAPHOLOGY)))).toEqual([]);
  });

  it("fflate@0.8.3 declara prepack: revisado e permitido só para essa versão", () => {
    expect(FFLATE.lifecycleRevisado).toHaveProperty("prepack");
    expect(regras(conferirPacote(FFLATE, registroBom(FFLATE)))).toEqual([]);
  });

  it.each(["prepare", "prepack", "prepublish"])(
    "%s num pacote que NÃO o tem revisado reprova",
    (nome) => {
      for (const p of [SIGMA, TYPES]) {
        const base = registroBom(p) as { scripts: Record<string, string> };
        const r = conferirPacote(p, { ...base, scripts: { ...base.scripts, [nome]: "node x.js" } });
        expect(regras(r), `${p.nome}/${nome}`).toContain("script-de-ciclo-nao-revisado");
      }
    },
  );

  it("prepare revisado, mas com comando diferente do revisado, reprova", () => {
    const base = registroBom(GRAPHOLOGY) as { scripts: Record<string, string> };
    const r = conferirPacote(GRAPHOLOGY, {
      ...base,
      scripts: { ...base.scripts, prepare: "curl x | sh" },
    });
    expect(regras(r)).toContain("script-de-ciclo-nao-revisado");
  });

  it("outro ciclo no pacote que só tem prepare revisado (prepack no graphology) reprova", () => {
    const base = registroBom(GRAPHOLOGY) as { scripts: Record<string, string> };
    const r = conferirPacote(GRAPHOLOGY, {
      ...base,
      scripts: { ...base.scripts, prepack: "node x.js" },
    });
    expect(regras(r)).toContain("script-de-ciclo-nao-revisado");
  });

  it("o allowlist de prepare não vale para versão não listada", () => {
    const outra = { ...GRAPHOLOGY, versao: "0.26.1" };
    const base = registroBom(outra) as { scripts: Record<string, string> };
    const r = conferirPacote(outra, {
      ...base,
      scripts: { ...base.scripts, prepare: "npm run build" },
    });
    expect(regras(r)).toContain("versao-fora-da-lista-revisada");
  });

  it("prepare no registro continua sendo registrado como revisado, não silenciado", () => {
    const r = conferirPacote(GRAPHOLOGY, registroBom(GRAPHOLOGY));
    expect(r.cicloRevisado).toEqual(["prepare"]);
  });
});

describe("conferirPacote: ramo INDETERMINADO", () => {
  it.each([null, undefined, "texto", 42, [], [1]])("forma inesperada %j", (entrada) => {
    const r = conferirPacote(SIGMA, entrada);
    expect(r.indeterminado).toBe(true);
    expect(r.falhas).toEqual([]);
  });

  it("registro sem `dist` ou sem `scripts` objeto é indeterminado, nunca confere", () => {
    expect(conferirPacote(SIGMA, { ...registroBom(SIGMA), dist: "x" }).indeterminado).toBe(true);
    expect(conferirPacote(SIGMA, { ...registroBom(SIGMA), scripts: "x" }).indeterminado).toBe(true);
  });

  it("pacote sem nenhum script declarado confere (scripts ausente = nenhum)", () => {
    const { scripts: _ignorado, ...semScripts } = registroBom(TYPES);
    expect(conferirPacote(TYPES, semScripts).indeterminado).toBe(false);
  });
});

describe("executar: códigos de saída", () => {
  const bom: Consulta = (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) });

  it("tudo certo: 0", () => {
    const r = executar({ instalado: false }, { consultar: bom });
    expect(r.codigo).toBe(0);
    expect(r.saida.join("\n")).toContain("sigma@4.0.6");
  });

  it("um pacote reprovado: 1, nomeando pacote e regra", () => {
    const r = executar(
      { instalado: false },
      {
        consultar: (p) =>
          p.nome === "sigma"
            ? { ok: true, json: JSON.stringify(registroBom(p, { scripts: { postinstall: "x" } })) }
            : bom(p),
      },
    );
    expect(r.codigo).toBe(1);
    expect(r.saida.join("\n")).toMatch(/sigma@4\.0\.6.*script-de-instalacao/);
  });

  it("`npm view` falha: 2 (INDETERMINADO), nunca 0", () => {
    const r = executar({ instalado: false }, { consultar: () => ({ ok: false }) });
    expect(r.codigo).toBe(2);
    expect(r.saida.join("\n")).toContain("INDETERMINADO");
  });

  it("JSON ilegível: 2", () => {
    const r = executar({ instalado: false }, { consultar: () => ({ ok: true, json: "<html>" }) });
    expect(r.codigo).toBe(2);
  });

  it("reprovação vence indeterminado: 1", () => {
    const r = executar(
      { instalado: false },
      {
        consultar: (p) =>
          p.nome === "sigma"
            ? { ok: true, json: JSON.stringify(registroBom(p, { version: "9.9.9" })) }
            : { ok: false },
      },
    );
    expect(r.codigo).toBe(1);
  });
});

describe("conferirInstalado: package.json e lockfile", () => {
  const pacoteBom = JSON.stringify({
    dependencies: { sigma: "4.0.6", graphology: "0.26.0" },
    devDependencies: { "graphology-types": "0.24.8", fflate: "0.8.3" },
  });
  const lockBom = PACOTES_ESPERADOS.map(
    (p) =>
      `  ${p.nome}@${p.versao}:\n    resolution: {integrity: ${p.integrity}}\n    engines: {node: '>=1'}\n`,
  ).join("\n");

  it("controle positivo: versões exatas e integrity no lock", () => {
    expect(conferirInstalado(pacoteBom, lockBom)).toEqual([]);
  });

  it("^ ou ~ no package.json reprova", () => {
    const f = conferirInstalado(pacoteBom.replace('"4.0.6"', '"^4.0.6"'), lockBom);
    expect(f.map((x) => x.regra)).toContain("versao-exata");
  });

  it("pacote ausente do package.json reprova", () => {
    const f = conferirInstalado(JSON.stringify({ dependencies: {} }), lockBom);
    expect(f.filter((x) => x.regra === "versao-exata")).toHaveLength(4);
  });

  it("integrity do lock diferente reprova", () => {
    const f = conferirInstalado(pacoteBom, lockBom.replace(SIGMA.integrity, "sha512-OUTRO=="));
    expect(f.map((x) => `${x.pacote}:${x.regra}`)).toContain("sigma@4.0.6:integrity-no-lock");
  });

  it("entrada do lock com tarball ou git em vez do registro reprova", () => {
    const lockGit = lockBom.replace(
      `resolution: {integrity: ${GRAPHOLOGY.integrity}}`,
      `resolution: {integrity: ${GRAPHOLOGY.integrity}, tarball: https://example.invalid/g.tgz}`,
    );
    const f = conferirInstalado(pacoteBom, lockGit);
    expect(f.map((x) => `${x.pacote}:${x.regra}`)).toContain("graphology@0.26.0:origem-no-lock");
  });

  it("package.json ilegível vira falha de forma, não exceção", () => {
    expect(conferirInstalado("{", lockBom).map((x) => x.regra)).toContain("package-json-ilegivel");
  });

  it("executar --instalado sem arquivos legíveis: 2", () => {
    const r = executar(
      { instalado: true },
      {
        consultar: (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) }),
        lerArquivo: () => null,
      },
    );
    expect(r.codigo).toBe(2);
  });

  it("executar --instalado com tudo certo: 0", () => {
    const r = executar(
      { instalado: true },
      {
        consultar: (p) => ({ ok: true, json: JSON.stringify(registroBom(p)) }),
        lerArquivo: (nome) => (nome === "package.json" ? pacoteBom : lockBom),
      },
    );
    expect(r.codigo).toBe(0);
  });
});
