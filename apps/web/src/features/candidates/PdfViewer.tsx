"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Download, Loader2, Maximize2, Minus, Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type PdfViewerProps = {
  fileUrl: string;
  fileName?: string | null;
  className?: string;
  pageMaxWidth?: number;
  /**
   * Called when the file cannot be loaded (missing, not a PDF). A caller that
   * passes it renders its own fallback instead of the viewer's error panel.
   */
  onLoadError?: () => void;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; numPages: number }
  | { status: "error" };

// pdfjs worker only needs wiring once per session.
let workerConfigured = false;

/**
 * In-app PDF viewer , renders résumés to <canvas> with pdfjs so the toolbar and
 * chrome are ours, not the browser's native PDF plugin. Pages fit the container
 * width (no dead side-gutters) and stay crisp on hi-dpi screens.
 *
 * Mirrors the client-side, no-server-round-trip approach of DocxViewer.
 */
export function PdfViewer({
  fileUrl,
  fileName,
  className,
  pageMaxWidth,
  onLoadError,
}: PdfViewerProps) {
  const t = useTranslations("features.candidates.pdfViewer");
  const rootRef = useRef<HTMLDivElement>(null);
  const onLoadErrorRef = useRef(onLoadError);
  useEffect(() => {
    onLoadErrorRef.current = onLoadError;
  }, [onLoadError]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  // PDFDocumentProxy , kept untyped to avoid importing pdfjs types at module load.
  const pdfRef = useRef<{
    numPages: number;
    getPage: (n: number) => Promise<unknown>;
    destroy?: () => void;
  } | null>(null);
  const renderTokenRef = useRef(0);
  const lastWidthRef = useRef(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [zoom, setZoom] = useState(1);
  // pdfjs is browser-only (canvas, worker, import.meta.url); render nothing on
  // the server so the client-only toolbar/canvas never hydrates against SSR markup.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  // ── Load the document ──────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    (async () => {
      setState({ status: "loading" });
      try {
        const pdfjs = await import("pdfjs-dist");
        if (!workerConfigured) {
          const workerBase = import.meta.url;
          pdfjs.GlobalWorkerOptions.workerSrc = !workerBase || workerBase.startsWith("file:")
            ? "/api/pdfjs/pdf.worker.min.mjs"
            : new URL("pdfjs-dist/build/pdf.worker.min.mjs", workerBase).toString();
          workerConfigured = true;
        }

        const pdf = await pdfjs.getDocument({ url: fileUrl }).promise;
        if (cancelled) {
          void (pdf as { destroy?: () => void }).destroy?.();
          return;
        }
        pdfRef.current = pdf as unknown as typeof pdfRef.current;
        setState({ status: "ready", numPages: pdf.numPages });
      } catch (err) {
        if (!cancelled) {
          // pdf.js errors carry the internal file URL; never show them.
          console.warn("PDF preview failed to load", err);
          setState({ status: "error" });
          onLoadErrorRef.current?.();
        }
      }
    })();

    return () => {
      cancelled = true;
      pdfRef.current?.destroy?.();
      pdfRef.current = null;
    };
  }, [fileUrl, t]);

  // ── Render every page at fit-width × zoom ──────────────────────────────────
  const render = useCallback(async () => {
    const pdf = pdfRef.current;
    const host = pagesRef.current;
    const scroller = scrollRef.current;
    if (!pdf || !host || !scroller) return;

    const token = ++renderTokenRef.current;
    const outputScale = Math.min(window.devicePixelRatio || 1, 2);
    lastWidthRef.current = scroller.clientWidth;
    const unclamped = scroller.clientWidth - 40;
    const available = pageMaxWidth
      ? Math.min(unclamped, pageMaxWidth)
      : unclamped;
    if (available <= 0) return;

    host.replaceChildren();

    for (let i = 1; i <= pdf.numPages; i++) {
      if (token !== renderTokenRef.current) return; // superseded by a newer run
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = (await pdf.getPage(i)) as any;
      const base = page.getViewport({ scale: 1 });
      const fit = available / base.width;
      const viewport = page.getViewport({ scale: fit * zoom });

      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      canvas.className = "mx-auto bg-white ring-1 ring-black/5";
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      host.appendChild(canvas);

      try {
        await page.render({
          canvasContext: ctx,
          viewport,
          transform:
            outputScale !== 1
              ? [outputScale, 0, 0, outputScale, 0, 0]
              : undefined,
        }).promise;
      } catch {
        // render canceled (newer run) or failed , leave the blank canvas
      }
    }
  }, [pageMaxWidth, zoom]);

  useEffect(() => {
    if (state.status !== "ready") return;
    render();
  }, [state, render]);

  // Re-fit when the container width changes. Guarded against the classic
  // ResizeObserver feedback loop: re-rendering pages can toggle the
  // scroller's vertical scrollbar, which changes clientWidth by a few
  // pixels, which re-triggers this observer forever (visible as endless
  // flicker). Only re-render when the width actually moved meaningfully.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      const width = scroller.clientWidth;
      if (Math.abs(width - lastWidthRef.current) < 2) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => render());
    });
    observer.observe(scroller);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [render]);

  const ready = state.status === "ready";

  if (!mounted) {
    return (
      <div
        className={cn(
          "flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-border bg-background text-sm text-muted-foreground shadow-sm shadow-black/[0.03]",
          className,
        )}
      >
        <Loader2 className="size-4 animate-spin" />
        {t("loading")}
      </div>
    );
  }

  // A file that cannot be previewed collapses to one line with the download.
  if (state.status === "error") {
    return (
      <div
        role="status"
        className="flex min-h-[72px] flex-wrap items-center justify-between gap-3 rounded-[var(--radius-inner)] bg-card-inset px-4 py-3"
      >
        <p className="text-body text-soft-ink">{t("previewUnavailable")}</p>
        <Button asChild size="sm" variant="outline">
          <a href={fileUrl} target="_blank" rel="noreferrer" download={fileName ?? undefined}>
            <Download className="size-4" />
            {t("downloadFile")}
          </a>
        </Button>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border border-border bg-background shadow-sm shadow-black/[0.03]",
        className,
      )}
    >
      {/* Toolbar , our iconography, not the browser's */}
      <div className="flex items-center gap-1 border-b bg-muted/35 px-2 py-1.5">
        <Button
          size="sm"
          variant="ghost"
          className="size-8 p-0 text-muted-foreground hover:text-foreground"
          onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}
          disabled={!ready}
          title={t("zoomOut")}
        >
          <Minus className="size-4" />
          <span className="sr-only">{t("zoomOut")}</span>
        </Button>
        <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="size-8 p-0 text-muted-foreground hover:text-foreground"
          onClick={() => setZoom((z) => Math.min(3, +(z + 0.2).toFixed(2)))}
          disabled={!ready}
          title={t("zoomIn")}
        >
          <Plus className="size-4" />
          <span className="sr-only">{t("zoomIn")}</span>
        </Button>
        {zoom !== 1 ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setZoom(1)}
          >
            {t("fit")}
          </Button>
        ) : null}

        <div className="ml-auto flex items-center gap-1">
          {ready ? (
            <span className="mr-1 text-xs tabular-nums text-muted-foreground">
              {t("pages", { count: state.numPages })}
            </span>
          ) : null}
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="size-8 p-0 text-muted-foreground hover:text-foreground"
            title={t("download")}
          >
            <a
              href={fileUrl}
              target="_blank"
              rel="noreferrer"
              download={fileName ?? undefined}
            >
              <Download className="size-4" />
              <span className="sr-only">{t("download")}</span>
            </a>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="size-8 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => rootRef.current?.requestFullscreen?.()}
            title={t("fullscreen")}
          >
            <Maximize2 className="size-4" />
            <span className="sr-only">{t("fullscreen")}</span>
          </Button>
        </div>
      </div>

      {/* Page canvases */}
      <div
        ref={scrollRef}
        className="relative flex-1 overflow-auto bg-muted/35 p-4 [scrollbar-gutter:stable] md:p-5"
      >
        {state.status === "loading" ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t("loading")}
          </div>
        ) : null}
        <div ref={pagesRef} className="flex flex-col items-center gap-4" />
      </div>
    </div>
  );
}
