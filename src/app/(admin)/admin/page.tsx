import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import {
  filaDeFichas,
  listarFontesDoPainel,
  pendentesDaFila,
} from "@/modules/acervo/consultas-admin";
import { contarPropostasPendentes } from "@/modules/acervo/consultas-graus";
import { metaDaLinhaDePropostas } from "@/modules/acervo/navegacao-admin";
import { estadoDoPainel } from "@/modules/assistente/admin-estado";
import { listarConvites } from "@/modules/convites/consultas";
import { lerEstadoDaChave } from "@/modules/identidade/cadastro-aberto/chave";
import { contarCadastrosAguardando } from "@/modules/identidade/cadastro-aberto/moderacao-leitura";
import { exigirAdmin } from "@/modules/identidade/sessao";
import { contagensDaFila } from "@/modules/mapa/consultas-revisao";
import { NAVEGACAO } from "@/modules/mapa/textos";
import { contarPropostasDeFontePendentesDoAdmin } from "@/modules/propostas-de-fonte/admin-leitura";
import { ADMIN_ENTRADA } from "@/modules/propostas-de-fonte/textos";
import { contarRetornosPendentes } from "@/modules/retornos/admin-leitura";

// Entrada da administração (UI-SPEC tela 10): as áreas, em linhas separadas por filete, com a pendência de cada uma.
// Uma contagem que não carrega não derruba a página: a linha fica sem contagem e o link segue valendo.
export const dynamic = "force-dynamic";

const plural = (n: number, um: string, varios: string) => (n === 1 ? `1 ${um}` : `${n} ${varios}`);

async function contar<T>(
  ler: () => Promise<T>,
  texto: (v: T) => string | null,
): Promise<string | null> {
  try {
    return texto(await ler());
  } catch (erro) {
    unstable_rethrow(erro);
    return null;
  }
}

export default async function PaginaAdministracao() {
  const sessao = await exigirAdmin();
  const [convites, fontes, fichas, graus, propostas, mapa, assistente] = await Promise.all([
    contar(listarConvites, (l) => {
      const n = l.filter((c) => c.estado === "pendente").length;
      return n === 0 ? "Nenhuma pendência" : plural(n, "convite pendente", "convites pendentes");
    }),
    contar(listarFontesDoPainel, (l) => {
      const n = l.filter((f) => f.emConflito).length;
      return n === 0
        ? "Nenhuma pendência"
        : plural(n, "Fonte em conflito com a carga", "Fontes em conflito com a carga");
    }),
    contar(
      () => filaDeFichas(sessao.sessao.id),
      (fila) => {
        const n = pendentesDaFila(fila);
        return n === 0 ? "Nenhuma pendência" : plural(n, "ficha a verificar", "fichas a verificar");
      },
    ),
    contar(
      () => contarPropostasPendentes(sessao.sessao.id),
      (n) =>
        n === 0
          ? "Nenhuma pendência"
          : plural(n, "proposta de Grau pendente", "propostas de Grau pendentes"),
    ),
    // A contagem de Propostas de fonte: o aviso de Proposta nova é SÓ ela, e a falha deixa a linha sem contagem.
    metaDaLinhaDePropostas(() => contarPropostasDeFontePendentesDoAdmin(), unstable_rethrow),
    contar(
      () => contagensDaFila(sessao.sessao.id),
      (c) =>
        c.resumo.pendentes === 0
          ? NAVEGACAO.semPendencia
          : NAVEGACAO.ligacoesARevisar(c.resumo.pendentes),
    ),
    // O estado do painel do Assistente: leitura que falha deixa a linha sem meta (nunca "Desligado" por engano).
    contar(estadoDoPainel, (e) =>
      e.ligado
        ? "Ligado"
        : e.pendencias.length === 0
          ? "Desligado"
          : `Desligado · ${plural(e.pendencias.length, "item falta", "itens faltam")}`,
    ),
  ]);
  // As três áreas novas (plano 06-41; RET-04, ABRE-02, ABRE-05): mesmas regras das outras — leitura que falha deixa a linha sem
  // contagem e o link segue valendo; o estado da chave em palavras, como o painel da IA (nunca "Desligado" por falha de leitura).
  const [retornosPendentes, cadastrosAguardando, chaveDoCadastro] = await Promise.all([
    contar(contarRetornosPendentes, (n) =>
      n === 0 ? "Nenhum retorno pendente" : plural(n, "retorno pendente", "retornos pendentes"),
    ),
    contar(contarCadastrosAguardando, (n) =>
      n === 0
        ? "Nenhum cadastro aguardando"
        : plural(n, "cadastro aguardando", "cadastros aguardando"),
    ),
    contar(
      () => lerEstadoDaChave(sessao.sessao.id),
      (e) => (e.aberto ? "Ligado" : "Desligado"),
    ),
  ]);
  const areas = [
    { href: "/admin/convites", rotulo: "Convites", meta: convites },
    { href: "/admin/acervo/fontes", rotulo: "Fontes", meta: fontes },
    { href: "/admin/acervo/fichas", rotulo: "Fichas a verificar", meta: fichas },
    { href: "/admin/acervo/graus", rotulo: "Graus propostos", meta: graus },
    { href: "/admin/acervo/propostas", rotulo: ADMIN_ENTRADA.destino, meta: propostas },
    { href: "/admin/mapa/revisao", rotulo: NAVEGACAO.destinoDeAdmin, meta: mapa },
    { href: "/admin/assistente", rotulo: "Assistente", meta: assistente },
    { href: "/admin/retornos", rotulo: "Retornos", meta: retornosPendentes },
    { href: "/admin/cadastros", rotulo: "Cadastros", meta: cadastrosAguardando },
    { href: "/admin/cadastro-aberto", rotulo: "Cadastro aberto", meta: chaveDoCadastro },
  ];
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <h1 className="text-display">Administração</h1>
      <p className="text-leitura">
        Convide e acompanhe as pessoas do grupo, cuide das Fontes do Acervo, verifique as fichas e
        aprove os Graus de certeza e ligue ou desligue o Assistente.
      </p>
      <ul className="flex flex-col border-y border-rule" data-slot="areas-de-administracao">
        {areas.map((a) => (
          <li
            key={a.href}
            className="relative flex min-h-16 flex-col justify-center border-b border-rule py-2 last:border-b-0 hover:bg-paper-soft has-[a:focus-visible]:bg-paper-soft"
          >
            <Link
              href={a.href}
              className="text-ui flex min-h-11 items-center rounded-sm font-semibold text-ink no-underline after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {a.rotulo}
            </Link>
            {a.meta ? <span className="text-meta -mt-1 pb-1 text-ink-muted">{a.meta}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
