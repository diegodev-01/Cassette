import { useRef } from "react";
import { QRCodeSVG } from "qrcode.react";
import { downloadBlob } from "../lib/download";

export const QR_LABEL = "QR code for this tape's share link";
export const QR_DOWNLOAD_NAME = "cassette-qr.svg";

interface ShareQrProps {
  /** The share URL. The caller renders this only when encoding succeeded. */
  url: string;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** The SVG as a standalone file: with its namespace and an XML declaration. */
function svgFile(svg: SVGSVGElement): Blob {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  if (!copy.getAttribute("xmlns")) copy.setAttribute("xmlns", SVG_NAMESPACE);
  const markup = new XMLSerializer().serializeToString(copy);
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${markup}`], {
    type: "image/svg+xml;charset=utf-8",
  });
}

/**
 * The share URL as a QR code (SVG, error correction level M, with the 4-module quiet zone) on a
 * light background, so it scans on the dark page. The phone camera opens the URL, so there is no
 * scanner in the app.
 */
export function ShareQr({ url }: ShareQrProps) {
  const svg = useRef<SVGSVGElement>(null);

  return (
    <div className="flex flex-col items-start gap-2">
      <QRCodeSVG
        ref={svg}
        value={url}
        size={288}
        level="M"
        boostLevel={false}
        marginSize={4}
        bgColor="#ffffff"
        fgColor="#000000"
        role="img"
        aria-label={QR_LABEL}
        className="h-auto max-w-full rounded"
      />
      <button
        type="button"
        onClick={() => {
          if (svg.current) downloadBlob(svgFile(svg.current), QR_DOWNLOAD_NAME);
        }}
        className={BUTTON}
      >
        Download QR (SVG)
      </button>
    </div>
  );
}
