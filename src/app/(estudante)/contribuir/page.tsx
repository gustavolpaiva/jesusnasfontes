import Link from "next/link";
import { Button } from "@/components/ui/button";
import { exigirSessao } from "@/modules/identidade/sessao";

// "Contribuir": só uma porta de entrada para o que já existe (propor uma fonte e enviar um retorno). Não tem formulário, campo, Server
// Action nem leitura própria: a validação do endereço e a curadoria ficam onde já estão (`/acervo/propor`, `/retornos/enviar`).
export const dynamic = "force-dynamic";
export const metadata = { title: "Contribuir" };

const TEXTOS = {
  eyebrow: "Contribuir",
  titulo: "Contribuir",
  lede: "Ajude a ampliar o que o site reúne sobre Jesus: indique uma fonte ou diga o que melhorar.",
  convite:
    "O Jesus nas Fontes é um projeto aberto, gratuito e filantrópico, feito com a ajuda de quem estuda. Você pode propor fontes, documentos (como link) e melhorias.",
  fonte: {
    titulo: "Propor uma fonte",
    descricao:
      "Vale texto antigo, obra de pesquisa, artigo, documento ou vídeo. Envie como um link (http ou https), com o autor, o título e o motivo de a fonte importar. O Admin faz a curadoria antes de ela entrar no Acervo.",
    acao: "Propor uma fonte",
    minhas: "Minhas propostas",
  },
  retorno: {
    titulo: "Enviar um retorno",
    descricao:
      "Um ajuste, uma correção ou uma melhoria: no site, numa Passagem, numa ficha ou no Mapa. O Admin responde com o motivo da decisão.",
    acao: "Enviar um retorno",
    meus: "Meus retornos",
  },
  cuidado:
    "Não envie arquivos nem dados pessoais. Links passam por curadoria antes de aparecer no site.",
} as const;

export default async function PaginaContribuir() {
  await exigirSessao();
  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 className="text-display">{TEXTOS.titulo}</h1>
        <p className="text-meta text-ink-muted">{TEXTOS.lede}</p>
        <p data-slot="convite-projeto-aberto">{TEXTOS.convite}</p>
      </header>

      <section aria-labelledby="contribuir-fonte" className="flex flex-col items-start gap-3">
        <h2 id="contribuir-fonte" className="text-lg font-semibold">
          {TEXTOS.fonte.titulo}
        </h2>
        <p>{TEXTOS.fonte.descricao}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button asChild variant="secondary">
            <Link href="/acervo/propor">{TEXTOS.fonte.acao}</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/acervo/propostas">{TEXTOS.fonte.minhas}</Link>
          </Button>
        </div>
      </section>

      <section aria-labelledby="contribuir-retorno" className="flex flex-col items-start gap-3">
        <h2 id="contribuir-retorno" className="text-lg font-semibold">
          {TEXTOS.retorno.titulo}
        </h2>
        <p>{TEXTOS.retorno.descricao}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button asChild variant="secondary">
            <Link href="/retornos/enviar">{TEXTOS.retorno.acao}</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/retornos">{TEXTOS.retorno.meus}</Link>
          </Button>
        </div>
      </section>

      <p className="text-meta text-ink-muted">{TEXTOS.cuidado}</p>
    </div>
  );
}
