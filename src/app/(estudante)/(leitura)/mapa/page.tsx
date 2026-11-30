import { ComoLerOsRotulos } from "@/components/mapa/como-ler-os-rotulos";
import { ExplorarMapa } from "@/components/mapa/explorar-mapa";
import { registrarErro } from "@/lib/registro";
import { exigirSessao } from "@/modules/identidade/sessao";
import { listarNosParaExplorar, type NoParaExplorar } from "@/modules/mapa/consultas";
import { BUSCA, NAVEGACAO } from "@/modules/mapa/textos";
import { FormularioBuscaMapa } from "./formulario-busca-mapa";

// Título fixo: o termo buscado nunca entra no título nem na URL (PRIV-04).
export const metadata = { title: BUSCA.titulo };

// Busca do Mapa (MAPA-01, MAPA-02, D-19): o termo NUNCA está na URL (a busca é um POST, ver `formulario-busca-mapa.tsx`),
// então a página não lê parâmetro algum e a resposta não é guardada em cache. Quem decide o que o Estudante enxerga é a
// política de linha do banco. O agrupamento pelo grego é da tela cliente; o "Explorar" (plano 03-39) é lido aqui, no servidor,
// e só aparece na tela sem resultado (a tela cliente o recebe como `ocioso`).
export const dynamic = "force-dynamic";

export default async function PaginaDoMapa() {
  await exigirSessao();
  // Uma falha ao ler as listas não derruba a busca: o "Explorar" some e o erro vai ao registro (sem termo algum).
  let listas: Record<"pessoa" | "lugar" | "tema", NoParaExplorar[]> = {
    pessoa: [],
    lugar: [],
    tema: [],
  };
  try {
    const [pessoa, lugar, tema] = await Promise.all([
      listarNosParaExplorar("pessoa"),
      listarNosParaExplorar("lugar"),
      listarNosParaExplorar("tema"),
    ]);
    listas = { pessoa: pessoa ?? [], lugar: lugar ?? [], tema: tema ?? [] };
  } catch (erro) {
    registrarErro("mapa-explorar", erro);
  }
  const temNo = listas.pessoa.length + listas.lugar.length + listas.tema.length > 0;
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{NAVEGACAO.itemDaFaixa}</p>
        <h1 className="text-display">{BUSCA.titulo}</h1>
        <p className="text-leitura">{BUSCA.lede}</p>
      </header>
      <FormularioBuscaMapa
        ocioso={
          temNo ? (
            <>
              <ComoLerOsRotulos />
              <ExplorarMapa listas={listas} />
            </>
          ) : null
        }
      />
    </div>
  );
}
