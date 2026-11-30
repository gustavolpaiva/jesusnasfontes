import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ErroZip, lerEntradaDoZip, TETO_ZIP_BYTES } from "../../../scripts/mapa/zip-seguro";

const bytes = (s: string) => new TextEncoder().encode(s);
const texto = (b: Uint8Array) => new TextDecoder().decode(b);

/**
 * Zip válido do fflate com o tamanho NÃO compactado da entrada `nome` regravado no diretório central: é a
 * bomba sintética — declara 1 GiB sem precisar de 1 GiB de conteúdo. A recusa tem de acontecer pelo valor
 * DECLARADO (no filtro, antes de inflar), o que a mensagem do erro prova.
 */
function declararNaoCompactado(zip: Uint8Array, nome: string, tamanho: number): Uint8Array {
  const copia = new Uint8Array(zip);
  const dv = new DataView(copia.buffer);
  let eocd = -1;
  for (let i = copia.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("EOCD não achado no zip de teste");
  const total = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < total; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("diretório central fora do lugar");
    const nomeLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const comentarioLen = dv.getUint16(p + 32, true);
    const lido = texto(copia.subarray(p + 46, p + 46 + nomeLen));
    if (lido === nome) dv.setUint32(p + 24, tamanho, true);
    p += 46 + nomeLen + extraLen + comentarioLen;
  }
  return copia;
}

describe("lerEntradaDoZip", () => {
  it("devolve o conteúdo da entrada pedida, e só dela", () => {
    const zip = zipSync({ "a.txt": bytes("alfa"), "b.txt": bytes("beta") });
    expect(texto(lerEntradaDoZip(zip, "b.txt"))).toBe("beta");
  });

  it("recusa a entrada pedida que não está no zip", () => {
    const zip = zipSync({ "a.txt": bytes("alfa") });
    expect(() => lerEntradaDoZip(zip, "nao-tem.txt")).toThrow(ErroZip);
  });

  it("recusa, sem inflar, a entrada que declara 1 GiB (zip bomb sintético)", () => {
    const bomba = declararNaoCompactado(
      zipSync({ "bomba.txt": bytes("pequeno") }),
      "bomba.txt",
      1024 ** 3,
    );
    // a mensagem prova a etapa: o tamanho DECLARADO no diretório central, antes de qualquer inflação
    expect(() => lerEntradaDoZip(bomba, "bomba.txt")).toThrow(
      /declara 1073741824 bytes, acima do teto de 67108864/,
    );
  });

  it("uma bomba em outra entrada não bloqueia a leitura da entrada pedida", () => {
    const zip = declararNaoCompactado(
      zipSync({ "bomba.txt": bytes("pequeno"), "bom.txt": bytes("bom") }),
      "bomba.txt",
      1024 ** 3,
    );
    expect(texto(lerEntradaDoZip(zip, "bom.txt"))).toBe("bom");
  });

  it("recusa nome com ..", () => {
    const zip = zipSync({ "../x": bytes("fora") });
    expect(() => lerEntradaDoZip(zip, "../x")).toThrow(ErroZip);
  });

  it("recusa nome absoluto (Unix e Windows)", () => {
    const zip = zipSync({ "/etc/x": bytes("a"), "C:\\x": bytes("b") });
    expect(() => lerEntradaDoZip(zip, "/etc/x")).toThrow(ErroZip);
    expect(() => lerEntradaDoZip(zip, "C:\\x")).toThrow(ErroZip);
  });

  it("entrada com nome suspeito que não é a pedida não bloqueia a leitura", () => {
    const zip = zipSync({ "../mal.txt": bytes("x"), "ok.txt": bytes("bom") });
    expect(texto(lerEntradaDoZip(zip, "ok.txt"))).toBe("bom");
  });

  it("teto menor por opção recusa pela declaração, sem inflar", () => {
    const zip = zipSync({ "a.txt": bytes("1234567890") });
    expect(() => lerEntradaDoZip(zip, "a.txt", { teto: 5 })).toThrow(
      /declara 10 bytes, acima do teto de 5/,
    );
    expect(lerEntradaDoZip(zip, "a.txt", { teto: 10 })).toBeDefined();
  });

  it("o teto padrão é 64 MiB descompactados no total", () => {
    expect(TETO_ZIP_BYTES).toBe(64 * 1024 * 1024);
  });
});
