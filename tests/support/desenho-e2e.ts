import { expect, type Page } from "@playwright/test";
import { paraEndereco } from "../../src/modules/mapa/endereco-da-passagem";
import { DESENHO } from "../../src/modules/mapa/textos";
import { convidarParaTeste, emailDeTeste, entrarPorLink, escrever } from "./login-e2e";
import { CENARIOS, ELEMENTOS } from "./mapa-semente";

// Apoio dos e2e da visão com o desenho (plano 03-44): a Passagem de 45 Referências cruzadas que o arquivo semeia, os
// endereços das telas e os localizadores dos botões e do quadro. Fica fora dos specs para um spec não importar o outro.

const endereco = (inicio: number, fim: number): string => {
  const e = paraEndereco(inicio, fim);
  if (!e) throw new Error(`sem endereço para ${inicio}-${fim}`);
  return e;
};

export const CRUZADAS = { inicio: 41012001, fim: 41012005, total: 45 } as const;
export const PASSAGEM_COM_45 = endereco(CRUZADAS.inicio, CRUZADAS.fim);
export const PASSAGEM_COM_9 = endereco(
  ELEMENTOS.passagemCompleta.inicio,
  ELEMENTOS.passagemCompleta.fim,
);
export const NO_COM_45 = `/mapa/no/${CENARIOS.noCom45Ligacoes.tipo}/${CENARIOS.noCom45Ligacoes.id}`;

let preparado: Promise<void> | undefined;
/** Idempotente e seguro entre os dois projetos do Playwright, que rodam este arquivo ao mesmo tempo no mesmo banco. */
export function prepararDesenho(): Promise<void> {
  preparado ??= escrever(
    `insert into acervo.mapa_ligacao
       (tipo, a_inicio, a_fim, b_tipo, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos,
        estado_revisao, exibir, chave_natural)
     select 'referencia_cruzada', $1::int, $2::int, 'passagem', 43005000 + g, 43005000 + g, 'extraida',
            'openbible-referencias', 'teste', g, 'nao_revisada', true, 'e2e-desenho-cruzada-' || g
       from generate_series(1, $3::int) g
     on conflict (chave_natural) do nothing`,
    [String(CRUZADAS.inicio), String(CRUZADAS.fim), String(CRUZADAS.total)],
  ).then(() => undefined);
  return preparado;
}

export async function entrar(page: Page, prefixo = "mapa-desenho"): Promise<void> {
  await prepararDesenho();
  const email = emailDeTeste(prefixo);
  await convidarParaTeste(email);
  await entrarPorLink(page, email);
}

export const grupoDeVisao = (page: Page) =>
  page.getByRole("group", { name: DESENHO.titulo, exact: true });
export const botaoDesenho = (page: Page) =>
  grupoDeVisao(page).getByRole("button", { name: DESENHO.verDesenho, exact: true });
export const botaoLista = (page: Page) =>
  grupoDeVisao(page).getByRole("button", { name: DESENHO.verEmLista, exact: true });
export const quadro = (page: Page) =>
  page.locator('[role="img"]').filter({ has: page.locator("canvas") });
export const linhasDosNos = (page: Page) =>
  page.locator('[data-slot="lista-dos-nos"] [data-slot="linha-de-ligacao"]');

/** Espera as transições de cor terminarem: o axe mede o contraste no meio da transição e acusa um falso defeito. */
export async function assentar(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  );
}

/** O desenho aberto e pintado: o canvas existe, tem tamanho e o Sigma teve tempo de desenhar o primeiro quadro. */
export async function esperarODesenho(page: Page): Promise<void> {
  await expect(quadro(page)).toBeVisible();
  await expect(page.locator('[role="img"] canvas').first()).toBeVisible();
  await page.waitForTimeout(800);
}
