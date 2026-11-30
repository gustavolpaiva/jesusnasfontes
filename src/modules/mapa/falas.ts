import { RESULTADO } from "./textos";

// Estado de fala de Jesus por versículo (plano 03-32; MAPA-02, D-10): a marcação vem de outra edição
// da Bíblia, projetada versículo a versículo — por isso o rótulo diz "(aproximada)" e o filtro "Só
// falas de Jesus" inclui `jesus` e `parcial`. O tipo é o mesmo que `acervo.mapa_fala.estado` guarda e
// `busca.ts` devolve (`FalaDoVersiculo`); os rótulos NÃO se repetem aqui: vêm das constantes de
// textos.ts (uma ocorrência por texto, o padrão da fase).

/** Estado da fala de Jesus no versículo (D-10); versículo sem linha em `mapa_fala` conta "nao". */
export type EstadoDeFala = "jesus" | "parcial" | "nao";

/** O rótulo do chip de fala da lista de resultado; "nao" não leva chip (null). */
export function rotuloDeFala(estado: EstadoDeFala): string | null {
  if (estado === "jesus") return RESULTADO.chipFalaDeJesus;
  if (estado === "parcial") return RESULTADO.chipFalaParcial;
  return null;
}
