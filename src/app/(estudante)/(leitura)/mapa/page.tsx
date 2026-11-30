import { exigirSessao } from "@/modules/identidade/sessao";
import { BUSCA, NAVEGACAO } from "@/modules/mapa/textos";
import { FormularioBuscaMapa } from "./formulario-busca-mapa";

// Título fixo: o termo buscado nunca entra no título nem na URL (PRIV-04).
export const metadata = { title: BUSCA.titulo };

// Busca do Mapa (MAPA-01, MAPA-02, D-19): o termo NUNCA está na URL (a busca é um POST, ver `formulario-busca-mapa.tsx`),
// então a página não lê parâmetro algum e a resposta não é guardada em cache. Quem decide o que o Estudante enxerga é a
// política de linha do banco. O "Explorar" e o agrupamento pelo grego entram no plano 03-39.
export const dynamic = "force-dynamic";

export default async function PaginaDoMapa() {
  await exigirSessao();
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{NAVEGACAO.itemDaFaixa}</p>
        <h1 className="text-display">{BUSCA.titulo}</h1>
        <p className="text-leitura">{BUSCA.lede}</p>
      </header>
      <FormularioBuscaMapa />
    </div>
  );
}
