import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { COMO_LER_GATILHO, COMO_LER_TEXTO } from "@/modules/mapa/rotulos";

// O explicativo dos rótulos de origem (UI-SPEC tela 4): um Collapsible FECHADO por padrão, uma
// vez por tela, nunca por linha. O gatilho e o texto vêm das constantes de rotulos.ts (o teste
// de uma ocorrência do plano 03 reprova qualquer cópia). O único estado de cliente do bloco é o
// do Collapsible do shadcn, já instalado.

export function ComoLerOsRotulos({ padraoAberto = false }: { padraoAberto?: boolean }) {
  return (
    <Collapsible
      data-slot="como-ler-os-rotulos"
      defaultOpen={padraoAberto}
      className="flex flex-col gap-1"
    >
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className="group -ml-4 self-start">
          {COMO_LER_GATILHO}
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.5}
            className="transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="text-leitura">{COMO_LER_TEXTO}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}
