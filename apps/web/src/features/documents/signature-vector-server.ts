import type { VectorExtractor } from "./signature-vector";

/**
 * The legacy PDF.js build is the server implementation of the same extractor.
 * It constructs a DOMMatrix at module load, although outline verification
 * never uses one.
 */
export async function serverVectorExtractor(): Promise<VectorExtractor> {
  if (!("DOMMatrix" in globalThis)) {
    (globalThis as Record<string, unknown>).DOMMatrix = class DOMMatrix {};
  }

  if (process.env.HARLY_WORKERS_RUNTIME === "1") {
    // Workerd can only load modules registered in the Worker bundle.
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    return pdfjs.SignatureExtractor as unknown as VectorExtractor;
  }

  const specifier = ["pdfjs-dist", "legacy/build/pdf.mjs"].join("/");
  const pdfjs = await import(/* webpackIgnore: true */ specifier);
  return (pdfjs as { SignatureExtractor: VectorExtractor }).SignatureExtractor;
}
