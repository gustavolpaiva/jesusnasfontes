// Lista fechada dos Temas que têm página pública. Fica fora de qualquer módulo com "server-only" porque o sitemap
// a importa. Tema fora daqui responde 404 antes de tocar o banco: o id da URL nunca vira consulta.
export const TEMAS_PUBLICOS = ["sermao-do-monte"] as const;
export type IdDeTemaPublico = (typeof TEMAS_PUBLICOS)[number];

export function ehTemaPublico(valor: string): valor is IdDeTemaPublico {
  return (TEMAS_PUBLICOS as readonly string[]).includes(valor);
}
