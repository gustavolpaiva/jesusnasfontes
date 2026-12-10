import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, emitirFicha } from "@/lib/humano";

// Os dois campos da verificação de humano (`src/lib/humano.ts`), emitidos NO SERVIDOR a cada renderização do formulário. A página, que é de
// servidor, cria este elemento e o passa ao formulário (cliente) como filho: o formulário só o posiciona dentro do `<form>`, e os dois campos viajam
// no POST, com ou sem JavaScript.
//   - armadilha: fora da tela por posição (não `display: none`: robô que ignora CSS a vê do mesmo jeito), `aria-hidden`, fora da ordem de
//     tabulação, sem preenchimento automático; o rótulo é neutro. Quem a preenche é recusado.
//   - ficha: o instante e a assinatura (`emitirFicha`); recusada se ausente, forjada, nova demais ou velha demais.
// `escopo` diz de qual formulário é a ficha (entra na assinatura): "cadastro", "entrar", "proposta" ou "retorno".
const FORA_DA_TELA = {
  position: "absolute",
  left: "-10000px",
  top: "auto",
  width: "1px",
  height: "1px",
  overflow: "hidden",
} as const;

export function CamposDeHumano({ escopo }: { escopo: string }) {
  return (
    <>
      <div aria-hidden="true" style={FORA_DA_TELA} data-slot="armadilha">
        <label htmlFor={`${escopo}-${CAMPO_DA_ARMADILHA}`}>Deixe em branco</label>
        <input
          id={`${escopo}-${CAMPO_DA_ARMADILHA}`}
          type="text"
          name={CAMPO_DA_ARMADILHA}
          defaultValue=""
          tabIndex={-1}
          autoComplete="off"
        />
      </div>
      <input type="hidden" name={CAMPO_DA_FICHA} value={emitirFicha(escopo)} readOnly />
    </>
  );
}
