import { ImageResponse } from "next/og";

// A imagem que aparece quando alguém cola o endereço do site numa conversa ou rede social. Só texto, nas cores do
// papel e da rubrica do site (tema claro): sem foto e sem fonte externa.
export const alt = "Jesus nas Fontes: estude Jesus sabendo de onde vem cada afirmação";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Imagem() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: "80px 96px",
        background: "#FAFAF7",
        color: "#1B1D22",
        borderLeft: "24px solid #9B1C1C",
      }}
    >
      <div style={{ fontSize: 34, color: "#9B1C1C", letterSpacing: 2 }}>JESUS NAS FONTES</div>
      <div style={{ fontSize: 76, lineHeight: 1.1, marginTop: 28, fontWeight: 600 }}>
        Estude Jesus sabendo de onde vem cada afirmação.
      </div>
      <div style={{ fontSize: 32, marginTop: 36, color: "#5A5C63" }}>
        Textos antigos, pesquisa histórica e tradições cristãs. Gratuito e de código aberto.
      </div>
    </div>,
    size,
  );
}
