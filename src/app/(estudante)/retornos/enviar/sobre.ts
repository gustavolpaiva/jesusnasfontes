import { registrarErro } from "@/lib/registro";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import { lerFonte } from "@/modules/acervo/consultas";
import { lerFicha } from "@/modules/acervo/consultas-ficha";
import { entornoDoNo } from "@/modules/mapa/consultas";
import { deEndereco } from "@/modules/mapa/endereco-da-passagem";
import type { Marca } from "@/modules/retornos/marca";

/**
 * O título do conteúdo marcado, lido do conteúdo (nunca da URL). `null` quando o conteúdo não existe ou não é visível ao
 * Estudante, ou quando a leitura falha: a página então ignora a marca inteira (nunca erro, nunca eco do parâmetro).
 */
export async function tituloDoConteudo(marca: Marca): Promise<string | null> {
  try {
    if (marca.alvo === "passagem") {
      const e = deEndereco(marca.id);
      return e ? referenciaDaPassagem(e.inicio, e.fim) : null;
    }
    if (marca.alvo === "ficha") {
      const lida = await lerFonte(marca.id);
      if (lida) return lida.fonte.titulo;
      return (await lerFicha(marca.id))?.titulo ?? null;
    }
    const no = await entornoDoNo({ tipo: marca.tipo, id: marca.id, ate: 0 });
    return no?.nome ?? null;
  } catch (erro) {
    registrarErro(`retorno-sobre-${marca.alvo}`, erro);
    return null;
  }
}
