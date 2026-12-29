import { registrarErro } from "@/lib/registro";
import { passagemParaFala } from "@/modules/audio/texto-para-fala";
import { dividirEmTrechos } from "@/modules/audio/trechos";
import type { EstudoCompleto } from "@/modules/conteudo/estudo";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { decompor, formatarReferencia, LIVROS, referenciaParaFala } from "@/modules/referencias";
import { lerPassagem } from "@/modules/texto";
import { PassagemBiblica, PassagemErro, type PassagemParaTela } from "./passagem-biblica";

const NOME_DA_EDICAO: Record<string, string> = {
  n4: "texto crítico, Nestle 1904",
  tr: "Textus Receptus",
};

const nomeDoLivro = (numero: number) => LIVROS.find((l) => l.numero === numero)?.nome ?? "";

// A referência falada nunca derruba a leitura: texto que o interpretador não entende fica sem ela.
function referenciaFalada(texto: string): string {
  try {
    return referenciaParaFala(texto);
  } catch {
    return "";
  }
}

/**
 * O texto bíblico de um Estudo. Chega separado do resto da página (Suspense): o Estudo aparece mesmo se a leitura do
 * texto demorar ou falhar, e a falha vira o erro do próprio bloco, com "Tentar de novo".
 *
 * `ligacoes` liga o link "Ver ligações desta Passagem" (MAPA-10), que leva a uma tela de quem entrou. O Estudo aberto
 * (sem sessão) passa `false`: o link levaria o visitante à entrada com o aviso de sessão terminada.
 */
export async function PassagemDoEstudo({
  estudo,
  idDoEstudo,
  ligacoes,
}: {
  estudo: EstudoCompleto;
  idDoEstudo: string;
  ligacoes: boolean;
}) {
  let passagem: PassagemParaTela;
  try {
    const lida = await lerPassagem(estudo.passagens);
    const falaveis = lida.trechos.map((trecho, indice) => ({
      referenciaFalada: referenciaFalada(estudo.passagens[indice]?.referenciaTexto ?? ""),
      capitulos: trecho.capitulos.map((c) => ({
        subtitulo: trecho.capitulos.length > 1 ? `${nomeDoLivro(c.livro)} ${c.capitulo}` : null,
        versiculos: c.versiculos.map((v) => ({ conteudo: v.conteudo })),
      })),
    }));
    passagem = {
      trechosParaOuvir: dividirEmTrechos(passagemParaFala(falaveis)),
      edicao: NOME_DA_EDICAO[lida.edicao] ?? lida.edicao,
      trechos: lida.trechos.map((trecho, indice) => ({
        referencia: formatarReferencia(estudo.passagens[indice]?.referenciaTexto ?? ""),
        capitulos: trecho.capitulos.map((c) => ({
          subtitulo: trecho.capitulos.length > 1 ? `${nomeDoLivro(c.livro)} ${c.capitulo}` : null,
          versiculos: c.versiculos.map((v) => ({
            chave: v.chave,
            numero: v.numero,
            conteudo: v.conteudo,
          })),
        })),
        mesclados: trecho.mesclados.map((m) => decompor(m.chave).versiculo),
        // O endereço nasce aqui: o navegador não leva a tabela dos livros.
        enderecoDasLigacoes: ligacoes ? paraEndereco(trecho.inicio, trecho.fim) : null,
      })),
    };
  } catch (erro) {
    // Só o contexto, o código e a classe vão para o registro: o erro do banco não entra nele.
    registrarErro("estudo-passagem", erro);
    return <PassagemErro />;
  }
  return <PassagemBiblica passagem={passagem} idDoEstudo={idDoEstudo} />;
}
