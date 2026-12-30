import type { Passagem, VersiculoLido } from "@/modules/texto/passagem";

/** Compara por chave canônica, sem depender da ordem ou da sobreposição dos trechos. */
export function compararEdicoes(
  exibida: Passagem,
  recebida: Passagem,
): { chave: number; exibida: string; recebida: string; duvidosoNaExibida: boolean }[] {
  const indexar = (passagem: Passagem) => {
    const indice = new Map<number, VersiculoLido>();
    for (const trecho of passagem.trechos) {
      for (const capitulo of trecho.capitulos) {
        for (const versiculo of capitulo.versiculos) indice.set(versiculo.chave, versiculo);
      }
    }
    return indice;
  };
  const a = indexar(exibida);
  const b = indexar(recebida);
  const normalizar = (texto: string) => texto.replace(/\s+/gu, " ").trim();
  return [...new Set([...a.keys(), ...b.keys()])]
    .sort((x, y) => x - y)
    .flatMap((chave) => {
      const x = a.get(chave);
      const y = b.get(chave);
      if (
        normalizar(x?.conteudo ?? "") === normalizar(y?.conteudo ?? "") &&
        (x?.duvidoso ?? false) === (y?.duvidoso ?? false)
      )
        return [];
      return [
        {
          chave,
          exibida: x?.conteudo ?? "",
          recebida: y?.conteudo ?? "",
          duvidosoNaExibida: x?.duvidoso ?? false,
        },
      ];
    });
}
