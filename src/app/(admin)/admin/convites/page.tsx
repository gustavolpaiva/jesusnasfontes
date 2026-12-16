import { unstable_rethrow } from "next/navigation";
import {
  contarConvites,
  listarConvites,
  type PaginaDeConvites,
} from "@/modules/convites/consultas";
import { exigirAdmin } from "@/modules/identidade/sessao";
import { FormularioConvite } from "./formulario-convite";
import { ListaConvites } from "./lista-convites";

// Depende da sessão e do banco: nunca gerada no build.
export const dynamic = "force-dynamic";

export const metadata = { title: "Convites" };

// A lista vem por página de 50, do convite mais recente ao mais antigo, e segue por `?cursor=` ("Mostrar mais"). O cadastro aberto
// cria um convite por cadastro público: sem página, a lista crescia sem limite. O total do título é contado no banco.
export default async function PaginaConvites({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { cursor: cursorBruto } = await searchParams;
  // Cursor que não é texto simples é ignorado (primeira página); a validação de fato é do módulo.
  const cursor = typeof cursorBruto === "string" && cursorBruto.length > 0 ? cursorBruto : null;
  // A guarda vem antes do try: quem não é Admin recebe a 404 (e não o "erro de carga").
  await exigirAdmin();
  let pagina: PaginaDeConvites | null = null;
  let total = 0;
  try {
    const [lida, contagem] = await Promise.all([listarConvites(cursor), contarConvites()]);
    pagina = lida;
    total = contagem.total;
  } catch (erro) {
    unstable_rethrow(erro);
    pagina = null;
  }
  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-6">
      <h1 className="text-display">Convites</h1>
      <p className="text-leitura">
        Convide uma pessoa pelo e-mail. Ela recebe a mensagem com o endereço do site para pedir o
        acesso.
      </p>
      <FormularioConvite />
      <ListaConvites
        convites={pagina?.convites ?? null}
        total={total}
        proximo={pagina?.proximo ?? null}
        continuacao={cursor !== null}
      />
    </div>
  );
}
