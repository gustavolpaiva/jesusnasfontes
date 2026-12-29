import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SOBRE } from "@/modules/apresentacao/textos";

// "Quem fez": texto do dono, em primeira pessoa. Só constantes de texto: nenhum dado, nenhuma sessão.
// Sem `force-static`: o layout raiz é dinâmico de propósito (nonce da política de conteúdo, tema e tamanho do texto).
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Quem fez",
  description:
    "Quem criou o Jesus nas Fontes e por quê: Gustavo Lopes Paiva, cristão, em primeira pessoa.",
  alternates: { canonical: "/sobre" },
};

export default function PaginaSobre() {
  return (
    <article className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col gap-3">
        <p className="text-label text-rubric">{SOBRE.eyebrow}</p>
        <h1 className="text-display">{SOBRE.titulo}</h1>
      </header>
      {SOBRE.secoes.map((secao) => (
        <section key={secao.titulo} className="flex flex-col gap-4">
          <h2 className="text-label text-ink-muted">{secao.titulo}</h2>
          {secao.paragrafos.map((p) => (
            <p key={p} className="text-leitura">
              {p}
            </p>
          ))}
        </section>
      ))}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-rule pt-8">
        <Button asChild variant="primary">
          <Link href="/estudo-aberto">{SOBRE.lerEstudo}</Link>
        </Button>
        <Button asChild variant="secondary">
          <Link href="/">{SOBRE.voltar}</Link>
        </Button>
      </div>
    </article>
  );
}
