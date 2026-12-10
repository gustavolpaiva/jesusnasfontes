// A marca de conteúdo do Retorno ("Informar um erro" a partir de uma página de leitura; pedido do dono, 10/12/2026).
// Módulo puro: o conteúdo marcado é identificado por um token curto e fechado, guardado no campo `referencia` do Retorno:
//   passagem:<endereço canônico>   ficha:<slug>   mapa:<tipo>/<id>
// O token é a ÚNICA fonte da rota interna que o Admin vê: nunca uma URL, nunca HTML, nunca texto livre. O que vem da URL
// (`?tipo=&alvo=&ref=`) é dado não confiável: só vale se casar a forma fechada abaixo e, na página, se o conteúdo existir;
// qualquer outra coisa é ignorada em silêncio (nunca erro, nunca eco). Nada aqui lança, abre rede ou lê arquivo.

import { deEndereco } from "@/modules/mapa/endereco-da-passagem";
import { ALVOS, type Alvo, LIMITES, normalizarTexto, TIPOS, type Tipo } from "./campos";

export type Marca =
  | { alvo: "passagem"; id: string }
  | { alvo: "ficha"; id: string }
  | { alvo: "mapa"; tipo: string; id: string };

/** O nome do campo ESCONDIDO que leva o token ao envio (emitido pelo servidor; reconferido na ação). */
export const CAMPO_DA_MARCA = "marca";

/** Os tipos de nó do Mapa (a lista fechada de `mapa/consultas.ts`, repetida aqui para o módulo ficar puro; o teste confere). */
export const TIPOS_DE_NO_DA_MARCA = ["pessoa", "lugar", "tema", "fonte"] as const;

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ID_DO_NO = /^[a-z0-9_-]+$/;
const TETO_DO_ID = 120;

/** Lê o token guardado em `referencia`. `null` para qualquer coisa fora da forma fechada. */
export function lerMarca(token: unknown): Marca | null {
  if (typeof token !== "string" || token.length > LIMITES.referencia) return null;
  const corte = token.indexOf(":");
  if (corte < 1) return null;
  const alvo = token.slice(0, corte);
  const resto = token.slice(corte + 1);
  if (resto.length === 0 || resto.length > TETO_DO_ID) return null;
  if (alvo === "passagem") {
    const e = deEndereco(resto);
    return e && e.canonico === resto ? { alvo, id: resto } : null;
  }
  if (alvo === "ficha") return SLUG.test(resto) ? { alvo, id: resto } : null;
  if (alvo === "mapa") {
    const barra = resto.indexOf("/");
    if (barra < 1) return null;
    const tipo = resto.slice(0, barra);
    const id = resto.slice(barra + 1);
    if (!(TIPOS_DE_NO_DA_MARCA as readonly string[]).includes(tipo)) return null;
    return ID_DO_NO.test(id) ? { alvo, tipo, id } : null;
  }
  return null;
}

/** O token que vai ao campo `referencia`. */
export function tokenDaMarca(m: Marca): string {
  return m.alvo === "mapa" ? `mapa:${m.tipo}/${m.id}` : `${m.alvo}:${m.id}`;
}

/** A rota INTERNA do conteúdo marcado, montada só de partes já validadas; `null` se o token não é uma marca. */
export function rotaDaMarca(token: unknown): string | null {
  const m = lerMarca(token);
  if (!m) return null;
  if (m.alvo === "passagem") return `/passagem/${m.id}`;
  if (m.alvo === "ficha") return `/acervo/${m.id}`;
  return `/mapa/no/${m.tipo}/${m.id}`;
}

/** O link "Informar um erro" de uma página de conteúdo: caminho interno fixo, com o token codificado. */
export function linkDeInformarErro(m: Marca): string {
  const p = new URLSearchParams({ tipo: "correcao", alvo: m.alvo, ref: tokenDaMarca(m) });
  return `/retornos/enviar?${p.toString()}`;
}

export type Prefill = { tipo?: Tipo; alvo?: Alvo; marca?: Marca };

type Consulta = Record<string, string | string[] | undefined>;

function umaVez(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Lê `?tipo=&alvo=&ref=` como PRÉ-PREENCHIMENTO. Valor fora da lista, repetido ou fora da forma é ignorado (nunca erro). A marca
 * vale só se o texto bruto já for o token normalizado (sem espaço, sem caractere de controle). Marca válida fixa o `alvo` coerente.
 */
export function lerPrefill(consulta: Consulta): Prefill {
  const saida: Prefill = {};
  const tipo = umaVez(consulta.tipo);
  if (tipo !== undefined && (TIPOS as readonly string[]).includes(tipo)) saida.tipo = tipo as Tipo;
  const alvo = umaVez(consulta.alvo);
  if (alvo !== undefined && (ALVOS as readonly string[]).includes(alvo)) saida.alvo = alvo as Alvo;
  const ref = umaVez(consulta.ref);
  if (ref !== undefined && ref.length <= LIMITES.referencia) {
    const n = normalizarTexto(ref, true);
    if (n.ok && n.texto === ref) {
      const marca = lerMarca(ref);
      if (marca) {
        saida.marca = marca;
        saida.alvo = marca.alvo;
      }
    }
  }
  return saida;
}
