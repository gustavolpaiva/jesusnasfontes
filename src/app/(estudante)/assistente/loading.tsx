import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando a rota do Assistente: título, lede e campo. A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="coluna-leitura">
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando…" />
    </div>
  );
}
