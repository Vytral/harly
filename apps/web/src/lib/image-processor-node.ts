import sharp from "sharp";

import {
  MAX_IMAGE_DIMENSION,
  MAX_INPUT_PIXELS,
  MAX_LOGO_DIMENSION,
  UnsupportedImageError,
  type ConvertLogoOptions,
  type ImageNormalizationMode,
} from "./image-processing-types";

const SUPPORTED_INPUT_FORMATS = new Set(["png", "jpeg", "webp", "svg"]);

/** Decode with the same pixel cap as uploads, so a crafted logo cannot exhaust memory. */
function openImage(input: Buffer) {
  return sharp(input, { limitInputPixels: MAX_INPUT_PIXELS });
}

/**
 * Convert user supplied images to stable raster formats before they are used
 * by the application. Logo trimming removes only pixels matching the image's
 * top-left background, which keeps normal transparent/solid padding without
 * trying to erase colors from inside the artwork.
 */
export async function normalizeImage(
  input: Buffer,
  mode: ImageNormalizationMode,
): Promise<{ buffer: Buffer; extension: "png" | "webp"; contentType: string }> {
  let pipeline = sharp(input, {
    animated: false,
    failOn: "error",
    limitInputPixels: MAX_INPUT_PIXELS,
  }).rotate();

  const metadata = await pipeline.metadata().catch(() => null);
  if (
    !metadata ||
    !metadata.format ||
    !SUPPORTED_INPUT_FORMATS.has(metadata.format)
  ) {
    throw new UnsupportedImageError();
  }

  if (mode === "logo") {
    pipeline = pipeline.trim().resize({
      width: MAX_LOGO_DIMENSION,
      height: MAX_LOGO_DIMENSION,
      fit: "inside",
      withoutEnlargement: true,
    });
    return {
      buffer: await pipeline.png().toBuffer(),
      extension: "png",
      contentType: "image/png",
    };
  }

  return {
    buffer: await pipeline
      .resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 88, effort: 4 })
      .toBuffer(),
    extension: "webp",
    contentType: "image/webp",
  };
}

/**
 * Convert an image buffer to a format compatible with email clients.
 * SVG is converted to PNG. Other formats are optimized.
 */
export async function convertEmailLogo(
  inputBuffer: Buffer,
  inputMimeType: string,
  options: ConvertLogoOptions = {},
): Promise<{ buffer: Buffer; mimeType: string; extension: string }> {
  const {
    format = "png",
    width = 400,
    height = 120,
    quality = 90,
  } = options;

  // Trim uniform-colour/transparent padding baked into the source artwork
  // (common with exported logos) before resizing. Falls back to the
  // untrimmed buffer if the image is a single flat colour (sharp throws).
  let trimmed = inputBuffer;
  try {
    trimmed = await openImage(inputBuffer).trim().toBuffer();
  } catch {
    // Nothing to trim (e.g. solid-colour image) — keep original.
  }

  // If input is already a raster format and matches target, just optimize
  if (
    inputMimeType === `image/${format}` &&
    !inputMimeType.includes("svg")
  ) {
    const optimized = await openImage(trimmed)
      .resize(width, height, { fit: "inside", withoutEnlargement: true })
      .toFormat(format, { quality })
      .toBuffer();
    return {
      buffer: optimized,
      mimeType: `image/${format}`,
      extension: format === "jpeg" ? "jpg" : format,
    };
  }

  // Convert SVG or other formats to target format
  let pipeline = openImage(trimmed).resize(width, height, {
    fit: "inside",
    withoutEnlargement: true,
  });

  switch (format) {
    case "jpeg":
      pipeline = pipeline.jpeg({ quality });
      break;
    case "webp":
      pipeline = pipeline.webp({ quality });
      break;
    case "png":
    default:
      pipeline = pipeline.png();
      break;
  }

  const buffer = await pipeline.toBuffer();
  const mimeType = `image/${format}`;
  const extension = format === "jpeg" ? "jpg" : format;

  return { buffer, mimeType, extension };
}

export async function renderSvgToPng(svg: string): Promise<Buffer> {
  return openImage(Buffer.from(svg)).png().toBuffer();
}
