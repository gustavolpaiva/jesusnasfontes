import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando "Propor uma Fonte": título e linhas dos campos, altura reservada. A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="coluna-leitura">
      <SkeletonBlock barrasDeCorpo={5} rotulo="Carregando o formulário…" />
    </div>
  );
}
