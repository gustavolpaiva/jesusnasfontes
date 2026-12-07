import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Papel é GLOBAL ao cluster (04-38, achado de classe do Codex): `grant <papel> to <papel>` confirmado fora de transação que volta e
// sem a trava de papéis deixa a pertinência visível a migrações de OUTROS bancos em paralelo (42501 intermitente). Todo teste de
// integração do Assistente que concede pertinência de papel tem de usar `comTravaDePapeis` ou `comPapelSabotado`.

const CONCEDE_PERTINENCIA = /\bgrant\s+(pg_[a-z_]+|jnf_[a-z_]+)\s+to\s+(jnf_[a-z_]+|public)\b/i;
const USA_A_TRAVA = /\b(comTravaDePapeis|comPapelSabotado)\b/;

function violaATravaDePapeis(texto: string): boolean {
  return CONCEDE_PERTINENCIA.test(texto) && !USA_A_TRAVA.test(texto);
}

const PASTA = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "integration",
  "assistente",
);

describe("pertinência de papel nos testes de integração do Assistente", () => {
  it("controle: a detecção acusa a concessão sem trava e aceita a com trava", () => {
    expect(
      violaATravaDePapeis('await admin.query("grant pg_read_all_data to jnf_assistente");'),
    ).toBe(true);
    expect(
      violaATravaDePapeis('quebra: "grant jnf_carga to jnf_app with inherit false, set true"'),
    ).toBe(true);
    expect(
      violaATravaDePapeis(
        'await comPapelSabotado(url, "grant pg_read_all_data to jnf_assistente", bloco);',
      ),
    ).toBe(false);
    expect(violaATravaDePapeis('await admin.query("grant select on acervo.x to jnf_app");')).toBe(
      false,
    );
  });

  it("nenhum teste de integração do Assistente concede pertinência de papel sem a trava", () => {
    const arquivos = readdirSync(PASTA).filter((n) => n.endsWith(".test.ts"));
    expect(arquivos.length).toBeGreaterThan(10);
    const violadores = arquivos.filter((n) =>
      violaATravaDePapeis(readFileSync(path.join(PASTA, n), "utf8")),
    );
    expect(violadores).toEqual([]);
  });
});
