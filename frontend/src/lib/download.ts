/** Offers `blob` to the user as a file download. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // The browser has started the download a few seconds later, so the URL can go.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
