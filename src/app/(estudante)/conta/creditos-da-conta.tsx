import Link from "next/link";
import { Button } from "@/components/ui/button";
import { registrarErro } from "@/lib/registro";
import { retirarCreditoDoFormulario } from "@/modules/credito-de-fonte/acoes";
import { type CreditoDoEstudante, listarMeusCreditos } from "@/modules/credito-de-fonte/credito";
import { CREDITO_NA_CONTA } from "@/modules/credito-de-fonte/textos";
import { CLASSE_DO_BLOCO, CLASSE_DO_TITULO } from "@/modules/privacidade/blocos-exportar-e-apagar";

// O bloco "Crédito nas Fontes" da página Conta (pedido do dono, 10/12/2026): as Propostas em que a pessoa pediu para ser creditada, cada
// uma com o botão de retirar (a Proposta passa a ser anônima). Só aparece quando há crédito pedido: sem ele não há o que retirar. O nome é
// texto da pessoa e entra só como texto React. A leitura falhar não derruba a Conta: o bloco some e o erro vai ao registro, sem o nome.

// A lista é paginada por cursor (link "Mostrar mais", sem JS): nenhum crédito fica inalcançável, nem o mais antigo de quem tem muitos.

export async function CreditosDaConta({
  estudanteId,
  cursor = null,
}: {
  estudanteId: string;
  cursor?: string | null;
}) {
  let creditos: CreditoDoEstudante[] = [];
  let proximoCursor: string | null = null;
  try {
    let pagina = await listarMeusCreditos(estudanteId, { cursor });
    // Página do cursor vazia (os créditos dela foram retirados): volta ao início em vez de esconder o bloco.
    if (pagina.itens.length === 0 && cursor !== null)
      pagina = await listarMeusCreditos(estudanteId);
    creditos = pagina.itens;
    proximoCursor = pagina.proximoCursor;
  } catch (erro) {
    registrarErro("conta-creditos", erro);
    return null;
  }
  if (creditos.length === 0) return null;
  return (
    <section
      aria-labelledby="conta-creditos"
      className={CLASSE_DO_BLOCO}
      data-slot="creditos-da-conta"
    >
      <h2 id="conta-creditos" className={CLASSE_DO_TITULO}>
        {CREDITO_NA_CONTA.titulo}
      </h2>
      <p className="text-leitura">{CREDITO_NA_CONTA.frase}</p>
      <ul className="flex flex-col gap-4">
        {creditos.map((c) => (
          <li
            key={c.propostaId}
            data-slot="credito-da-conta"
            data-proposta={c.propostaId}
            className="flex flex-col gap-2"
          >
            <p className="text-leitura [overflow-wrap:anywhere]">
              <span className="font-semibold">{c.titulo}</span>
              <span className="text-ink-muted">{`, ${c.autor}`}</span>
            </p>
            <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              {`Crédito: ${c.nome} · ${CREDITO_NA_CONTA.situacao[c.situacao]}`}
            </p>
            <form action={retirarCreditoDoFormulario}>
              <input type="hidden" name="propostaId" value={c.propostaId} />
              <Button type="submit" variant="secondary">
                {CREDITO_NA_CONTA.retirar}
              </Button>
            </form>
          </li>
        ))}
      </ul>
      {proximoCursor !== null ? (
        <Link
          href={`/conta?creditos=${proximoCursor}`}
          data-slot="mais-creditos"
          className="text-ui inline-flex min-h-11 items-center self-start underline"
        >
          {CREDITO_NA_CONTA.maisCreditos}
        </Link>
      ) : null}
    </section>
  );
}
