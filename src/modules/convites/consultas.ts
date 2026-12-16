import "server-only";
import { exigirAdmin } from "@/modules/identidade/sessao";
import {
  type ConviteListado,
  contarConvitesNucleo,
  type EstadoDoConvite,
  listarConvitesNucleo,
  type PaginaDeConvites,
} from "./listagem";

export type { ConviteListado, EstadoDoConvite, PaginaDeConvites };

// Uma página da lista de convites, do mais recente ao mais antigo. Só Admin com o segundo fator.
export async function listarConvites(depois: string | null = null): Promise<PaginaDeConvites> {
  const sessao = await exigirAdmin();
  return listarConvitesNucleo({ depois, emailDoAdmin: sessao.usuario.email });
}

// Total e pendentes, contados no banco. Só Admin com o segundo fator.
export async function contarConvites(): Promise<{ total: number; pendentes: number }> {
  await exigirAdmin();
  return contarConvitesNucleo();
}
