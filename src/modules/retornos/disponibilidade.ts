import { dentroDoTeto, lerTexto } from "@/app/(estudante)/(leitura)/passagem/[ref]/leitura";
import { registrarErro } from "@/lib/registro";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import { lerFonte } from "@/modules/acervo/consultas";
import { lerFicha } from "@/modules/acervo/consultas-ficha";
import { entornoDoNo } from "@/modules/mapa/consultas";
import { deEndereco } from "@/modules/mapa/endereco-da-passagem";
import type { Marca } from "./marca";

// A marca de conteúdo ("Informar um erro") só vale se a rota que ela gera ABRE de verdade para o Estudante. Este é o ÚNICO critério, usado
// pela tela de envio (pré-preenchimento) e pela Server Action (reconferência): cada tipo usa a mesma regra da página dele, não uma cópia.
//   Passagem: endereço canônico, dentro do teto de versículos e com texto (`dentroDoTeto` e `lerTexto` da própria página da Passagem);
//   ficha/Fonte: `lerFonte` ou `lerFicha`, as leituras da página `/acervo/[slug]` (só publicada/verificada);
//   Mapa: `entornoDoNo`, a consulta da página do nó (inexistente ou Tema escondido = nulo = 404).
// Devolve o título lido do conteúdo, ou `null` (não abre, não existe, falha de leitura): nunca lança.

export async function tituloSeAbre(marca: Marca): Promise<string | null> {
  try {
    if (marca.alvo === "passagem") {
      const e = deEndereco(marca.id);
      if (!e || !dentroDoTeto(e.inicio, e.fim)) return null;
      const referencia = referenciaDaPassagem(e.inicio, e.fim);
      const texto = await lerTexto(e.inicio, e.fim, referencia);
      return texto === "vazio" || texto === "erro" ? null : referencia;
    }
    if (marca.alvo === "ficha") {
      const lida = await lerFonte(marca.id);
      if (lida) return lida.fonte.titulo;
      return (await lerFicha(marca.id))?.titulo ?? null;
    }
    const no = await entornoDoNo({ tipo: marca.tipo, id: marca.id, ate: 0 });
    return no?.nome ?? null;
  } catch (erro) {
    registrarErro(`retorno-marca-${marca.alvo}`, erro);
    return null;
  }
}
