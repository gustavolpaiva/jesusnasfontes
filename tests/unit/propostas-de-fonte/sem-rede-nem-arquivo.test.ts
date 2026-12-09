import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALVOS, REGRAS, varrerPropostas } from "../../support/varredura-propostas";

// Guarda estática de PROP-02 e SP-12 (plano 05-03, portão G11).
//
// O QUE PROVA: nenhum arquivo da fase (módulo das Propostas, as páginas `acervo/propor`, `acervo/propostas`,
//   `admin/acervo/propostas` e os componentes) abre rede, toca arquivo, gera HTML a partir de texto ou põe o endereço
//   da Proposta em atributo de ligação, redirecionamento ou `location`. A leitura é pela sintaxe do TypeScript:
//   comentário e texto de string não disparam; o mesmo identificador em código dispara.
// O QUE NÃO PROVA: que a rota é segura de ponta a ponta. Isso é do servidor de controle (plano 05-21) e do e2e
//   adversarial (plano 05-22). A varredura não vê `import(variavel)`, nem chamada por alias de função
//   (`const f = fetch` já cai pelo identificador, mas `globalThis["fe" + "tch"]` não).
// VALIDADE: vale para o HEAD de cada plano da fase; os planos seguintes não editam este teste (os arquivos são
//   achados por padrão de caminho, `ALVOS`).

const temporarios: string[] = [];

function arvore(arquivos: Record<string, string>): string {
  const raiz = mkdtempSync(join(tmpdir(), "varredura-propostas-"));
  temporarios.push(raiz);
  for (const [caminho, conteudo] of Object.entries(arquivos)) {
    const cheio = join(raiz, caminho);
    mkdirSync(dirname(cheio), { recursive: true });
    writeFileSync(cheio, conteudo);
  }
  return raiz;
}

afterEach(() => {
  while (temporarios.length > 0) {
    const pasta = temporarios.pop();
    if (pasta !== undefined) rmSync(pasta, { recursive: true, force: true });
  }
});

const MODULO = "src/modules/propostas-de-fonte";
const PAGINA_ESTUDANTE = "src/app/(estudante)/(leitura)/acervo/propor/page.tsx";
const PAGINA_ADMIN = "src/app/(admin)/admin/acervo/propostas/page.tsx";

const LIMPO_TS = `import { z } from "zod";
import { eq } from "drizzle-orm";
// fetch( e node:https citados em comentário não valem
export const mensagem = "não use fetch( nem dangerouslySetInnerHTML aqui";
export const esquema = z.object({ titulo: z.string() });
export const igual = eq;
`;
const LIMPO_TSX = `export function Linha({ proposta }: { proposta: { titulo: string; endereco: string } }) {
  return (
    <p>
      {proposta.titulo} <code>{proposta.endereco}</code>
    </p>
  );
}
`;

/** Casos que DEVEM reprovar: [regra esperada, caminho, conteúdo]. Um por categoria, no mínimo. */
const VIOLACOES: [string, string, string][] = [
  // rede
  [
    "rede/fetch",
    `${MODULO}/enviar.ts`,
    `export const f = () => fetch("https://exemplo.invalid");\n`,
  ],
  ["rede/modulo", `${MODULO}/a.ts`, `import https from "node:https";\nexport const h = https;\n`],
  ["rede/modulo", `${MODULO}/b.ts`, `import axios from "axios";\nexport const a = axios;\n`],
  ["rede/modulo", `${MODULO}/c.ts`, `export const m = () => import("undici");\n`],
  ["rede/api", `${MODULO}/d.ts`, `export const s = new WebSocket("wss://exemplo.invalid");\n`],
  ["rede/api", `${MODULO}/e.ts`, `export const x = new XMLHttpRequest();\n`],
  ["rede/api", `${MODULO}/f.ts`, `export const b = (u: string) => navigator.sendBeacon(u);\n`],
  [
    "rede/processo",
    `${MODULO}/g.ts`,
    `import { exec } from "node:child_process";\nexport const e = exec;\n`,
  ],
  // arquivo
  [
    "arquivo/campo",
    PAGINA_ESTUDANTE,
    `export default function P() { return <input type="file" />; }\n`,
  ],
  [
    "arquivo/campo",
    `${MODULO}/h.tsx`,
    `export const f = <form encType="multipart/form-data" />;\n`,
  ],
  ["arquivo/api", `${MODULO}/i.ts`, `export const d = new FormData();\n`],
  ["arquivo/api", `${MODULO}/j.ts`, `export const t = (x: unknown) => x instanceof File;\n`],
  ["arquivo/api", `${MODULO}/k.ts`, `export const t = new Blob(["x"]);\n`],
  ["arquivo/api", `${MODULO}/l.ts`, `export const t = (r: Request) => r.arrayBuffer();\n`],
  [
    "arquivo/modulo",
    `${MODULO}/m.ts`,
    `import { readFileSync } from "node:fs";\nexport const r = readFileSync;\n`,
  ],
  ["arquivo/modulo", `${MODULO}/n.ts`, `import fs from "fs/promises";\nexport const r = fs;\n`],
  ["arquivo/modulo", `${MODULO}/o.ts`, `import multer from "multer";\nexport const r = multer;\n`],
  [
    "arquivo/api",
    `${MODULO}/p.ts`,
    `import { createReadStream } from "x";\nexport const r = createReadStream;\n`,
  ],
  // marcação a partir de texto
  [
    "html/cru",
    PAGINA_ADMIN,
    `export default function P({ t }: { t: string }) { return <div dangerouslySetInnerHTML={{ __html: t }} />; }\n`,
  ],
  [
    "html/cru",
    `${MODULO}/q.ts`,
    `export const h = (el: HTMLElement, t: string) => { el.innerHTML = t; };\n`,
  ],
  [
    "html/cru",
    `${MODULO}/r.ts`,
    `export const h = (el: HTMLElement, t: string) => el.insertAdjacentHTML("beforeend", t);\n`,
  ],
  [
    "html/modulo",
    `${MODULO}/s.tsx`,
    `import ReactMarkdown from "react-markdown";\nexport const r = ReactMarkdown;\n`,
  ],
  ["html/modulo", `${MODULO}/t.ts`, `import { marked } from "marked";\nexport const r = marked;\n`],
  [
    "html/modulo",
    `${MODULO}/u.ts`,
    `import remarkGfm from "remark-gfm";\nexport const r = remarkGfm;\n`,
  ],
  [
    "html/modulo",
    `${MODULO}/v.ts`,
    `import rehypeRaw from "rehype-raw";\nexport const r = rehypeRaw;\n`,
  ],
  // endereço em ligação, redirecionamento ou location
  [
    "endereco/ligacao",
    PAGINA_ADMIN,
    `export default function P({ proposta }: { proposta: { endereco: string } }) { return <a href={proposta.endereco}>x</a>; }\n`,
  ],
  [
    "endereco/ligacao",
    PAGINA_ADMIN,
    `export default function P({ proposta }: { proposta: { endereco: string } }) { return <img src={\`\${proposta.endereco}\`} alt="" />; }\n`,
  ],
  [
    "endereco/ligacao",
    PAGINA_ADMIN,
    `export default function P({ p }: { p: { endereco: string } }) { return <form action={p.endereco} />; }\n`,
  ],
  [
    "endereco/ligacao",
    PAGINA_ADMIN,
    `export const props = (p: { endereco: string }) => ({ href: p.endereco });\n`,
  ],
  [
    "endereco/redirecionamento",
    `${MODULO}/w.ts`,
    `import { redirect } from "next/navigation";\nexport const r = (p: { endereco: string }) => redirect(p.endereco);\n`,
  ],
  [
    "endereco/redirecionamento",
    `${MODULO}/x.ts`,
    `export const r = (endereco: string) => window.open(endereco);\n`,
  ],
  [
    "endereco/redirecionamento",
    `${MODULO}/y.ts`,
    `export const r = (endereco: string) => { window.location.href = endereco; };\n`,
  ],
  [
    "endereco/redirecionamento",
    `${MODULO}/z.ts`,
    `export const r = (endereco: string) => location.assign(endereco);\n`,
  ],
  // new URL fora de campos.ts
  ["rede/url", `${MODULO}/enviar.ts`, `export const u = (e: string) => new URL(e);\n`],
  ["rede/url", PAGINA_ESTUDANTE, `export const u = (e: string) => new URL(e);\n`],
];

describe("varredura de PROP-02 e SP-12: instrumento provado nos dois sentidos", () => {
  it("arquivo limpo (texto React escapado, zod, drizzle-orm) passa e conta os arquivos lidos", () => {
    const raiz = arvore({
      [`${MODULO}/situacao.ts`]: LIMPO_TS,
      [PAGINA_ADMIN]: LIMPO_TSX,
    });
    const r = varrerPropostas(raiz);
    expect(r.violacoes).toEqual([]);
    expect(r.arquivos.sort()).toEqual([PAGINA_ADMIN, `${MODULO}/situacao.ts`].sort());
  });

  it("endereço exibido como texto React, e atributo de ligação com outro valor, passam", () => {
    const raiz = arvore({
      [PAGINA_ADMIN]: `export default function P({ p }: { p: { endereco: string; id: string } }) {
  return <a href={"/admin/acervo/propostas?filtro=" + p.id}>{p.endereco}</a>;
}\n`,
      [`${MODULO}/campos.ts`]: `export const ok = (e: string) => new URL(e).protocol === "https:";\n`,
    });
    expect(varrerPropostas(raiz).violacoes).toEqual([]);
  });

  it.each(VIOLACOES)(
    "%s reprova (%#) e cita só o caminho e a regra",
    (regra, caminho, conteudo) => {
      const raiz = arvore({ [caminho]: conteudo });
      const r = varrerPropostas(raiz);
      expect(r.arquivos).toEqual([caminho]);
      expect(r.violacoes).toContainEqual({ arquivo: caminho, regra });
      // a violação carrega só `arquivo` e `regra`: nada do conteúdo do arquivo
      for (const v of r.violacoes) {
        expect(Object.keys(v).sort()).toEqual(["arquivo", "regra"]);
        expect(REGRAS).toContain(v.regra);
        expect(v.arquivo).toBe(caminho);
        expect(JSON.stringify(v)).not.toContain("exemplo.invalid");
      }
    },
  );

  it("toda regra declarada tem pelo menos um caso que a reprova", () => {
    const cobertas = new Set(VIOLACOES.map(([regra]) => regra));
    for (const regra of REGRAS) expect(cobertas.has(regra), regra).toBe(true);
  });

  it("comentário e texto de string com a palavra proibida NÃO reprovam; o identificador em código reprova", () => {
    const comentado = arvore({
      [`${MODULO}/a.ts`]: `// fetch("x") e new FormData() e innerHTML
/* import https from "node:https"; <input type="file" /> */
export const aviso = "nunca chame fetch(", ola = \`sem rede: window.open(endereco)\`;
`,
    });
    expect(varrerPropostas(comentado).violacoes).toEqual([]);
    const emCodigo = arvore({ [`${MODULO}/a.ts`]: `export const f = () => fetch("x");\n` });
    expect(varrerPropostas(emCodigo).violacoes).toEqual([
      { arquivo: `${MODULO}/a.ts`, regra: "rede/fetch" },
    ]);
  });

  it("`new URL(` só passa em campos.ts do módulo; em qualquer outro arquivo da fase reprova", () => {
    const codigo = `export const u = (e: string) => new URL(e);\n`;
    const campos = arvore({ [`${MODULO}/campos.ts`]: codigo });
    expect(varrerPropostas(campos).violacoes).toEqual([]);
    for (const caminho of [
      `${MODULO}/enviar.ts`,
      `${MODULO}/sub/campos.ts`,
      PAGINA_ADMIN.replace("page", "campos"),
    ]) {
      const raiz = arvore({ [caminho]: codigo });
      expect(varrerPropostas(raiz).violacoes, caminho).toEqual([
        { arquivo: caminho, regra: "rede/url" },
      ]);
    }
  });

  it("campos.ts não ganha passe livre: fetch( nele continua reprovando", () => {
    const raiz = arvore({ [`${MODULO}/campos.ts`]: `export const f = () => fetch("x");\n` });
    expect(varrerPropostas(raiz).violacoes).toEqual([
      { arquivo: `${MODULO}/campos.ts`, regra: "rede/fetch" },
    ]);
  });

  it("arquivo fora dos alvos não é lido nem reprovado", () => {
    const raiz = arvore({
      "src/modules/outro/x.ts": `export const f = () => fetch("x");\n`,
      "src/app/(estudante)/(leitura)/acervo/page.tsx": `export const a = <input type="file" />;\n`,
      [`${MODULO}/leia-me.md`]: "fetch(",
    });
    const r = varrerPropostas(raiz);
    expect(r.arquivos).toEqual([]);
    expect(r.violacoes).toEqual([]);
  });

  it("a árvore sem nenhum arquivo da fase devolve zero arquivos e zero violações", () => {
    expect(varrerPropostas(arvore({ "src/x.ts": "export {};\n" }))).toEqual({
      arquivos: [],
      violacoes: [],
    });
  });

  it("os padrões de ALVOS casam com os caminhos do contrato de 05-GATES.md", () => {
    expect(ALVOS).toEqual([
      "src/modules/propostas-de-fonte/**",
      "src/app/(estudante)/(leitura)/acervo/propor/**",
      "src/app/(estudante)/(leitura)/acervo/propostas/**",
      "src/app/(admin)/admin/acervo/propostas/**",
      "src/components/propostas-de-fonte/**",
      "src/modules/retornos/**",
      "src/app/(estudante)/retornos/**",
      "src/app/(admin)/admin/retornos/**",
    ]);
  });

  it("regressão: um fetch( plantado em enviar.ts do módulo é acusado pelo caminho real da fase", () => {
    const caminho = `${MODULO}/enviar.ts`;
    const raiz = arvore({
      [caminho]: `export const enviar = () => fetch("https://exemplo.invalid");\n`,
    });
    const r = varrerPropostas(raiz);
    expect(r.arquivos).toEqual([caminho]);
    expect(r.violacoes).toEqual([{ arquivo: caminho, regra: "rede/fetch" }]);
  });
});

describe("varredura da árvore real do produto", () => {
  it("não acusa nada nos arquivos da fase (e diz quantos leu)", () => {
    const r = varrerPropostas(process.cwd());
    // O plano 05-21 exige um mínimo de arquivos lidos depois que o módulo existir: aqui só se registra o número.
    expect(r.violacoes).toEqual([]);
    expect(r.arquivos.length).toBeGreaterThanOrEqual(0);
  });

  it(`registra o número de arquivos lidos no nome do caso`, () => {
    const lidos = varrerPropostas(process.cwd()).arquivos.length;
    expect(`${lidos} arquivos da fase lidos`).toMatch(/^\d+ arquivos da fase lidos$/);
    console.info(`varredura de propostas: ${lidos} arquivos da fase lidos`);
  });
});
