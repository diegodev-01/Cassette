import { useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { downloadBlob } from "../lib/download";

export const QR_LABEL = "QR code for this tape's share link";
export const QR_DOWNLOAD_NAME = "cassette-qr.svg";
export const QR_PNG_DOWNLOAD_NAME = "cassette-qr.png";
export const QR_PNG_FAILED_MESSAGE = "Couldn't make the PNG. Download the SVG instead.";

/** Side of the PNG in pixels. The SVG is vector, so the PNG is drawn large enough to print. */
export const QR_PNG_SIZE = 1024;

interface ShareQrProps {
  /** The share URL, or `null` when there is no link to draw (the buttons are then disabled). */
  url: string | null;
  /** Id of the text that says why there is no link. The disabled buttons point to it. */
  blockedReasonId?: string;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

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

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The QR image did not load."));
    image.src = src;
  });
}

/**
 * Draws the SVG on a canvas and returns it as a PNG. Native APIs only: the SVG is serialised,
 * loaded as an image from a Blob URL, and drawn without smoothing so the modules stay sharp.
 */
async function pngFile(svg: SVGSVGElement, size: number): Promise<Blob> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  if (!copy.getAttribute("xmlns")) copy.setAttribute("xmlns", SVG_NAMESPACE);
  copy.setAttribute("width", String(size));
  copy.setAttribute("height", String(size));
  const markup = new XMLSerializer().serializeToString(copy);
  const source = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await loadImage(source);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas.");
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, size, size);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No PNG."))), "image/png");
    });
  } finally {
    URL.revokeObjectURL(source);
  }
}

/**
 * The share URL as a QR code (SVG, error correction level M, with the 4-module quiet zone) on a
 * light background, so it scans on the dark page, with downloads as SVG and as PNG. The phone
 * camera opens the URL, so there is no scanner in the app.
 */
export function ShareQr({ url, blockedReasonId }: ShareQrProps) {
  const svg = useRef<SVGSVGElement>(null);
  const [failed, setFailed] = useState(false);
  const blocked = url === null;
  const describedBy = blocked ? blockedReasonId : undefined;

  const downloadPng = async () => {
    if (!svg.current) return;
    setFailed(false);
    try {
      downloadBlob(await pngFile(svg.current, QR_PNG_SIZE), QR_PNG_DOWNLOAD_NAME);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      {url !== null && (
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
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={blocked}
          aria-describedby={describedBy}
          onClick={() => {
            if (svg.current) downloadBlob(svgFile(svg.current), QR_DOWNLOAD_NAME);
          }}
          className={BUTTON}
        >
          Download QR (SVG)
        </button>
        <button
          type="button"
          disabled={blocked}
          aria-describedby={describedBy}
          onClick={() => void downloadPng()}
          className={BUTTON}
        >
          Download QR (PNG)
        </button>
      </div>
      {failed && (
        <p role="status" className="font-mono text-sm text-amber-300">
          {QR_PNG_FAILED_MESSAGE}
        </p>
      )}
    </div>
  );
}
