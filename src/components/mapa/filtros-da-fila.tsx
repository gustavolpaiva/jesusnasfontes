import { Check } from "lucide-react";
import Link from "next/link";
import { item, livre, marcado } from "@/components/acervo/filtro-nivel";
import type {
  ContagensPorEstado,
  EstadoDoFiltro,
  TipoDoFiltro,
} from "@/modules/mapa/consultas-revisao";
import { FILA } from "@/modules/mapa/textos";

// Os dois filtros da fila de revisão (UI-SPEC tela 7), na forma de LINKS como o `FiltroNivel`: dois `nav`, cada um com o seu
// `aria-label`. Estado e tipo vão na URL (`?estado=`, `?tipo=`): não são dado sensível e o endereço fica compartilhável. O padrão
// ("Pendentes" e "Todos") não escreve nada na URL. A seleção nunca depende só de cor: preenchimento invertido, `check` e
// `aria-current="true"`. Alvo de 44 px (o molde do `FiltroNivel`).

export const BASE_DA_FILA = "/admin/mapa/revisao";

/** O endereço da fila para um estado, um tipo e (opcional) um limite; o padrão não aparece na URL. */
export function enderecoDaFila(estado: EstadoDoFiltro, tipo: TipoDoFiltro, ate?: number): string {
  const parametros = new URLSearchParams();
  if (estado !== "pendentes") parametros.set("estado", estado);
  if (tipo !== "todos") parametros.set("tipo", tipo);
  if (ate !== undefined && ate > 20) parametros.set("ate", String(ate));
  const texto = parametros.toString();
  return texto === "" ? BASE_DA_FILA : `${BASE_DA_FILA}?${texto}`;
}

function Opcao({ href, rotulo, ativo }: { href: string; rotulo: string; ativo: boolean }) {
  return (
    <li className="flex">
      <Link
        href={href}
        aria-current={ativo ? "true" : undefined}
        data-slot="filtro-da-fila-item"
        className={`${item} ${ativo ? marcado : livre}`}
      >
        {ativo ? <Check aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" /> : null}
        <span>{rotulo}</span>
      </Link>
    </li>
  );
}

const ROTULO_DO_ESTADO: Record<EstadoDoFiltro, (n: number) => string> = {
  pendentes: FILA.filtros.pendentes,
  confirmadas: FILA.filtros.confirmadas,
  corrigidas: FILA.filtros.corrigidas,
  removidas: FILA.filtros.removidas,
  todas: FILA.filtros.todas,
};

const ROTULO_DO_TIPO: Record<TipoDoFiltro, string> = {
  todos: FILA.filtros.todos,
  temas: FILA.filtros.temas,
  paralelas: FILA.filtros.paralelas,
};

type Props = {
  estado: EstadoDoFiltro;
  tipo: TipoDoFiltro;
  contagens: ContagensPorEstado;
};

export function FiltrosDaFila({ estado, tipo, contagens }: Props) {
  return (
    <div className="flex flex-col gap-3" data-slot="filtros-da-fila">
      <nav aria-label={FILA.filtros.estadoDaRevisao} data-slot="filtro-do-estado">
        <ul className="flex flex-wrap gap-2">
          {(Object.keys(ROTULO_DO_ESTADO) as EstadoDoFiltro[]).map((e) => (
            <Opcao
              key={e}
              href={enderecoDaFila(e, tipo)}
              rotulo={ROTULO_DO_ESTADO[e](contagens[e])}
              ativo={estado === e}
            />
          ))}
        </ul>
      </nav>
      <nav aria-label={FILA.filtros.tipoDeLigacao} data-slot="filtro-do-tipo">
        <ul className="flex flex-wrap gap-2">
          {(Object.keys(ROTULO_DO_TIPO) as TipoDoFiltro[]).map((t) => (
            <Opcao
              key={t}
              href={enderecoDaFila(estado, t)}
              rotulo={ROTULO_DO_TIPO[t]}
              ativo={tipo === t}
            />
          ))}
        </ul>
      </nav>
    </div>
  );
}
