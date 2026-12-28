/**
 * The pictures of a resume that could be a portrait. Free of server and
 * database imports: the PDF part runs in the reader process.
 */
/** Smallest source image, in pixels, that can be a usable portrait. */
export const MIN_PHOTO_PIXELS = 96;
/** Accepted width / height range of the source image. */
export const MIN_ASPECT = 0.6;
export const MAX_ASPECT = 1.5;
/** An image covering more of the page than this is a scan or background. */
export const MAX_PAGE_COVERAGE = 0.4;
/** Printed size, in points (1/72 in), below which an image is an icon or logo. */
export const MIN_PLACED_POINTS = 28;
/** Grey-level standard deviation below which an image is a flat fill. */
export const MIN_STDEV = 12;
/** Side of the square output, at most. */
export const OUTPUT_SIZE = 512;

export const MAX_SOURCE_PIXELS = 25_000_000;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_CANDIDATES = 12;
const EXTRACTION_TIMEOUT_MS = 10_000;
const OUTPUT_QUALITY = 85;

/** A decoded or encoded source image plus where and how big it was placed. */
export type Candidate = {
  input: Buffer;
  raw?: { width: number; height: number; channels: 1 | 3 | 4 };
  width: number;
  height: number;
  /** Printed size in points; null when the format does not say. */
  placed: { width: number; height: number } | null;
  /** Fraction of the page covered; null when unknown. */
  coverage: number | null;
};

/** Source-shape rules shared by every format. */
export function isPlausiblePortraitShape(candidate: {
  width: number;
  height: number;
  placed: { width: number; height: number } | null;
  coverage: number | null;
}): boolean {
  const { width, height, placed, coverage } = candidate;
  if (width < MIN_PHOTO_PIXELS || height < MIN_PHOTO_PIXELS) return false;
  if (width * height > MAX_SOURCE_PIXELS) return false;
  const aspect = width / height;
  if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) return false;
  if (placed) {
    if (placed.width < MIN_PLACED_POINTS || placed.height < MIN_PLACED_POINTS) return false;
    const placedAspect = placed.width / placed.height;
    if (placedAspect < MIN_ASPECT || placedAspect > MAX_ASPECT) return false;
  }
  if (coverage !== null && coverage > MAX_PAGE_COVERAGE) return false;
  return true;
}

/** Largest printed area first; the pixel area when the format has no layout. */
export function byPreference(a: Candidate, b: Candidate): number {
  const area = (c: Candidate) => (c.placed ? c.placed.width * c.placed.height : c.width * c.height);
  return area(b) - area(a);
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

type Matrix = [number, number, number, number, number, number];

/** Matrix product with `m` applied first, then `n` (PDF "m x n"). */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export async function pdfCandidates(buffer: Buffer): Promise<Candidate[]> {
  const { getDocumentProxy, getResolvedPDFJS } = await import("unpdf");
  const { OPS } = await getResolvedPDFJS();
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  try {
    const page = await pdf.getPage(1);
    const [x0, y0, x1, y1] = page.view as [number, number, number, number];
    const pageArea = Math.abs((x1 - x0) * (y1 - y0));
    const operatorList = await page.getOperatorList();

    const found: Candidate[] = [];
    const stack: Matrix[] = [];
    let ctm: Matrix = IDENTITY;

    for (let i = 0; i < operatorList.fnArray.length; i++) {
      const op = operatorList.fnArray[i];
      const args = operatorList.argsArray[i];
      if (op === OPS.save) {
        stack.push(ctm);
      } else if (op === OPS.restore) {
        ctm = stack.pop() ?? ctm;
      } else if (op === OPS.transform) {
        ctm = multiply(args as Matrix, ctm);
      } else if (op === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        if (Array.isArray(args?.[0])) ctm = multiply(args[0] as Matrix, ctm);
      } else if (op === OPS.paintFormXObjectEnd) {
        ctm = stack.pop() ?? ctm;
      } else if (op === OPS.paintImageXObject) {
        if (found.length >= MAX_CANDIDATES * 2) continue;
        const key = args[0] as string;
        const image = await new Promise<
          { data?: Uint8ClampedArray; width?: number; height?: number } | undefined
        >((resolve) => {
          (key.startsWith("g_") ? page.commonObjs : page.objs).get(key, resolve);
        });
        if (!image?.data || !image.width || !image.height) continue;
        const { width, height, data } = image;
        if (width * height > MAX_SOURCE_PIXELS || data.length > MAX_IMAGE_BYTES * 4) continue;
        const channels = data.length / (width * height);
        if (channels !== 1 && channels !== 3 && channels !== 4) continue;

        const placedWidth = Math.hypot(ctm[0], ctm[1]);
        const placedHeight = Math.hypot(ctm[2], ctm[3]);
        found.push({
          input: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
          raw: { width, height, channels },
          width,
          height,
          placed: { width: placedWidth, height: placedHeight },
          coverage: pageArea > 0 ? (placedWidth * placedHeight) / pageArea : null,
        });
      }
    }
    return found;
  } finally {
    void pdf.loadingTask.destroy().catch(() => undefined);
  }
}

