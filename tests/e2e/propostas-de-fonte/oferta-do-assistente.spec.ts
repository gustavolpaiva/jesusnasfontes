import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  FAIXA_DE_ORIGEM,
  MENSAGENS_DO_ENVIO,
} from "../../../src/modules/propostas-de-fonte/textos";
import { semearAceiteDoAssistente, semearAFonteDoAssistente } from "../../support/assistente-e2e";
import {
  encerrarOEstadoDoAssistente,
  ligarAssistenteDeTeste,
  tomarOEstadoDoAssistente,
} from "../../support/assistente-ligado";
import { procurarNoLog } from "../../support/captura-logs";
import { esperarHidratado } from "../../support/hidratacao";
import {
  contar,
  convidarParaTeste,
  emailDeTeste,
  entrarPorLink,
  escrever,
  idDoUsuario,
  lerTexto,
} from "../../support/login-e2e";
import { conferirBancoDescartavel } from "../../support/propostas-de-fonte-e2e";

// A oferta do Assistente ao formulário de Proposta, ponta a ponta (plano 05-30; ROADMAP Fase 5 critério 1; ASST-04, PROP-01; AD5-10; T-05-78, T-05-79).
// Percurso REAL com o motor FICTÍCIO em loopback (G10): pergunta sem Fonte -> estado `sem_fonte` -> convite "Propor uma Fonte" -> formulário com a
// faixa -> envio -> Proposta gravada com origem `assistente`. A pergunta do Estudante é dado pessoal: o marcador dela (só letras, único por execução)
// não pode estar em URL, título, nenhum campo da Proposta nem no registro do servidor; o formulário abre VAZIO.
// Todas as asserções são sobre as linhas DESTA execução (o Estudante e a Proposta dele), nunca totais globais.
// Só `--project=computador` (o interruptor do Assistente é global; WebKit NÃO EXERCIDO).
//
// Critérios da captura (escritos ANTES de olhar; JNF_CAPTURAS_DIR liga as capturas `05-30-*.png`):
//   C1 `05-30-sem-fonte`: título "O Acervo ainda não tem Fonte para isso" e o convite "Propor uma Fonte" visíveis, sem texto da pergunta no convite.
//   C2 `05-30-formulario`: faixa de origem com o texto fixo, cinco campos vazios, nenhum eco da pergunta.
//   C3 `05-30-enviada`: "Proposta enviada" e a mensagem fixa; formulário ausente.

const CAMPOS = ["autor", "titulo", "edicao", "motivo", "endereco", "origem"] as const;
type Campo = (typeof CAMPOS)[number];
type CamposDaProposta = Record<Campo, string>;

/** Os campos de `marca` que aparecem em `campos`, SEM distinção de caixa. Cobre TODOS os campos da Proposta. */
function camposQueVazam(campos: CamposDaProposta, marca: string): Campo[] {
  const m = marca.toLowerCase();
  return CAMPOS.filter((c) => campos[c].toLowerCase().includes(m));
}

/** `n` letras minúsculas aleatórias (a busca do Acervo não parte um marcador só de letras). */
const letras = (n: number) =>
  Array.from(randomBytes(n), (b) => String.fromCharCode(97 + (b % 26))).join("");

const PREFIXO_DO_TITULO = "Obra da oferta";
let donoId: string | undefined;

async function capturar(page: Page, nome: string): Promise<void> {
  const pasta = process.env.JNF_CAPTURAS_DIR;
  if (!pasta) return;
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({ path: join(pasta, `05-30-${nome}.png`), fullPage: true });
}

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.describe("oferta do Assistente ao formulário de Proposta", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Só o projeto computador: o interruptor do Assistente é global e o WebKit é NÃO EXERCIDO.",
  );

  test.beforeAll(async () => {
    test.setTimeout(1_500_000);
    await tomarOEstadoDoAssistente();
    await ligarAssistenteDeTeste();
    await semearAFonteDoAssistente();
  });

  test.afterAll(async () => {
    try {
      // Limpeza SÓ do que a execução registrou: a Proposta do Estudante desta execução (teto 1), lida antes, conferindo dono e título,
      // com busca estrita de 1 linha; divergiu = aborta sem escrever.
      if (donoId !== undefined) {
        conferirBancoDescartavel(process.env.DATABASE_URL_OWNER);
        const n = await contar(
          "select count(*) as n from privado.proposta_de_fonte where estudante_id = $1",
          [donoId],
        );
        if (n > 1)
          throw new Error("Recusado: mais de 1 Proposta do Estudante da execução; nada apagado.");
        if (n === 1) {
          const id = await lerTexto(
            "select id::text as t from privado.proposta_de_fonte where estudante_id = $1",
            [donoId],
          );
          const titulo = await lerTexto(
            "select titulo as t from privado.proposta_de_fonte where id = $1::uuid",
            [id],
          );
          const dono = await lerTexto(
            "select estudante_id::text as t from privado.proposta_de_fonte where id = $1::uuid",
            [id],
          );
          if (dono !== donoId || !titulo.startsWith(PREFIXO_DO_TITULO)) {
            throw new Error("Recusado: a linha lida não bate com o registro; nada apagado.");
          }
          await escrever(
            "delete from privado.proposta_de_fonte where id = $1::uuid and estudante_id = $2",
            [id, donoId],
          );
        }
      }
    } finally {
      // Também em falha: o Assistente volta a DESLIGADO (T-05-79).
      await encerrarOEstadoDoAssistente(donoId === undefined ? undefined : [donoId]);
    }
  });

  test("o detector de vazamento acusa cada campo, sem distinção de caixa (controle positivo)", () => {
    const marca = `perguntaqualquer${letras(12)}`;
    const limpo: CamposDaProposta = {
      autor: "a",
      titulo: "t",
      edicao: "e",
      motivo: "m",
      endereco: "https://exemplo.invalid/x",
      origem: "assistente",
    };
    expect(camposQueVazam(limpo, marca)).toEqual([]);
    let testados = 0;
    for (const campo of CAMPOS) {
      for (const variante of [marca, marca.toUpperCase()]) {
        expect(camposQueVazam({ ...limpo, [campo]: `x ${variante} y` }, marca)).toEqual([campo]);
        testados++;
      }
    }
    expect(testados).toBe(CAMPOS.length * 2);
  });

  test("da pergunta sem Fonte à Proposta enviada, sem a pergunta atravessar", async ({ page }) => {
    const pergunta = `perguntaoferta${letras(18)}`;
    const email = emailDeTeste("oferta-assistente");
    await convidarParaTeste(email);
    await semearAceiteDoAssistente(email);
    await entrarPorLink(page, email);
    donoId = await idDoUsuario(email);
    const dono = donoId;

    const urls: string[] = [];
    const titulos: string[] = [];
    page.on("request", (r) => urls.push(r.url()));
    page.on("framenavigated", (f) => urls.push(f.url()));

    // Controle do instrumento de log: um marcador posto de propósito numa URL aparece no registro do servidor.
    const controle = `controleoferta${letras(18)}`;
    await page.goto(`/acervo/busca?controle=${controle}`);
    await expect.poll(() => procurarNoLog(controle)).toBe(true);

    // 1. A pergunta que o Acervo não cobre (marcador só de letras, desconhecido do Acervo).
    await page.goto("/assistente");
    const entrada = page.getByLabel("Sua pergunta");
    await esperarHidratado(entrada);
    await entrada.fill(`Qual a velocidade do vento em ${pergunta}?`);
    await page.getByRole("button", { name: "Perguntar" }).click();
    await expect(
      page.getByRole("heading", { name: "O Acervo ainda não tem Fonte para isso" }),
    ).toBeVisible();
    titulos.push(await page.title());
    const convite = page.getByRole("link", { name: "Propor uma Fonte" });
    await expect(convite).toHaveCount(1);
    await expect(convite).toBeVisible();
    await expect(convite).toHaveAttribute("href", "/acervo/propor?origem=assistente");
    expect((await convite.evaluate((a) => a.outerHTML)).toLowerCase()).not.toContain(pergunta);
    await capturar(page, "sem-fonte");

    // 2. Um clique: o formulário, com a faixa e os cinco campos VAZIOS; o endereço só tem o parâmetro `origem`.
    await convite.click();
    await expect(page).toHaveURL(/\/acervo\/propor\?origem=assistente$/);
    const u = new URL(page.url());
    expect([...u.searchParams.keys()]).toEqual(["origem"]);
    expect(u.searchParams.get("origem")).toBe("assistente");
    const enviar = page.getByRole("button", { name: "Enviar proposta", exact: true });
    await esperarHidratado(enviar);
    const faixa = page
      .getByRole("status")
      .filter({ hasText: FAIXA_DE_ORIGEM.replace(/^\S+\.\s+/, "") });
    await expect(faixa).toBeVisible();
    for (const nome of ["Autor", "Título", "Edição", "Motivo", "Endereço (opcional)"]) {
      await expect(page.getByLabel(nome, { exact: true })).toHaveValue("");
    }
    titulos.push(await page.title());
    await capturar(page, "formulario");

    // 3. Envia com outros marcadores.
    const v = {
      autor: `autor${letras(10)}`,
      titulo: `${PREFIXO_DO_TITULO} ${letras(10)}`,
      edicao: `edicao${letras(10)}`,
      motivo: `motivo${letras(10)}`,
      endereco: `https://exemplo.invalid/${letras(10)}`,
    };
    await page.getByLabel("Autor", { exact: true }).fill(v.autor);
    await page.getByLabel("Título", { exact: true }).fill(v.titulo);
    await page.getByLabel("Edição", { exact: true }).fill(v.edicao);
    await page.getByLabel("Motivo", { exact: true }).fill(v.motivo);
    await page.getByLabel("Endereço (opcional)", { exact: true }).fill(v.endereco);
    await enviar.click();
    await expect(page.getByRole("heading", { level: 2, name: "Proposta enviada" })).toBeVisible();
    await expect(page.getByText(MENSAGENS_DO_ENVIO.enviada.replace(/^\S+\.\s+/, ""))).toBeVisible();
    await expect(page.locator("form")).toHaveCount(0);
    titulos.push(await page.title());
    await capturar(page, "enviada");

    // 4. O banco: UMA Proposta do Estudante, com origem `assistente`, textos exatos e nenhum campo com a pergunta.
    expect(
      await contar("select count(*) as n from privado.proposta_de_fonte where estudante_id = $1", [
        dono,
      ]),
    ).toBe(1);
    const lido = async (col: Campo) =>
      lerTexto(`select ${col} as t from privado.proposta_de_fonte where estudante_id = $1`, [dono]);
    const gravada: CamposDaProposta = {
      autor: await lido("autor"),
      titulo: await lido("titulo"),
      edicao: await lido("edicao"),
      motivo: await lido("motivo"),
      endereco: await lido("endereco"),
      origem: await lido("origem"),
    };
    expect(gravada.origem).toBe("assistente");
    expect(gravada.titulo).toBe(v.titulo);
    expect(gravada.motivo).toBe(v.motivo);
    expect(camposQueVazam(gravada, pergunta)).toEqual([]);

    // 5. A pergunta não está em URL, título nem registro do servidor (minúsculas e codificada); nada saiu da máquina.
    expect(urls.length).toBeGreaterThan(5);
    const decodificadas = urls.map((x) => decodeURIComponent(x).toLowerCase());
    expect(decodificadas.some((x) => x.includes(pergunta))).toBe(false);
    expect(titulos.length).toBe(3);
    expect(titulos.some((t) => t.toLowerCase().includes(pergunta))).toBe(false);
    expect(procurarNoLog(pergunta)).toBe(false);
    expect(procurarNoLog(encodeURIComponent(pergunta))).toBe(false);
    const hosts = new Set(urls.filter((x) => /^https?:/.test(x)).map((x) => new URL(x).hostname));
    for (const h of hosts) expect(["127.0.0.1", "localhost", "[::1]"]).toContain(h);
  });
});
