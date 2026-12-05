import { getCloudflareContext } from "@opennextjs/cloudflare";

import {
  MAX_IMAGE_DIMENSION,
  MAX_INPUT_PIXELS,
  MAX_LOGO_DIMENSION,
  UnsupportedImageError,
  type ConvertLogoOptions,
  type ImageFormat,
  type ImageNormalizationMode,
} from "./image-processing-types";

type ImageInput = ReadableStream<Uint8Array>;
type Transform = {
  width: number;
  height: number;
  fit: "scale-down";
  trim?: "color";
};
type Output = { format: `image/${ImageFormat}`; quality?: number; anim: false };

interface ImagesBinding {
  info(stream: ImageInput): Promise<{ format: string; width?: number; height?: number }>;
  input(stream: ImageInput): {
    transform(options: Transform): {
      output(options: Output): Promise<{ response(): Response }>;
    };
  };
}

declare global {
  interface CloudflareEnv {
    HARLY_IMAGES?: ImagesBinding;
    HARLY_READ_FONT?: () => Promise<Uint8Array>;
    HARLY_RENDER_SVG?: (input: Uint8Array, maxPixels: number) => Promise<Uint8Array>;
  }
}

const SUPPORTED_INPUT_FORMATS = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

function imageEnvironment() {
  const { HARLY_IMAGES, HARLY_RENDER_SVG, HARLY_READ_FONT } = getCloudflareContext().env;
  if (!HARLY_IMAGES || !HARLY_RENDER_SVG || !HARLY_READ_FONT) {
    throw new Error("The Cloudflare image processor is missing required bindings.");
  }
  return { HARLY_IMAGES, HARLY_RENDER_SVG, HARLY_READ_FONT };
}

function imageStream(input: Uint8Array): ImageInput {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(input);
      controller.close();
    },
  });
}

function looksLikeSvg(input: Uint8Array): boolean {
  // SVG can begin with an XML declaration or comment. Leave parsing and validation
  // to the renderer. Other accepted input formats never start with a text tag.
  return new TextDecoder().decode(input.subarray(0, 256)).trimStart().startsWith("<");
}

async function readImage(
  env: ReturnType<typeof imageEnvironment>,
  input: Buffer,
  mimeHint?: string,
): Promise<Uint8Array> {
  if (mimeHint === "image/svg+xml" || looksLikeSvg(input)) {
    try {
      return await env.HARLY_RENDER_SVG(input, MAX_INPUT_PIXELS);
    } catch {
      throw new UnsupportedImageError();
    }
  }
  const metadata = await env.HARLY_IMAGES.info(imageStream(input)).catch(() => null);
  if (
    !metadata?.width ||
    !metadata.height ||
    (!mimeHint && !SUPPORTED_INPUT_FORMATS.has(metadata.format)) ||
    metadata.width * metadata.height > MAX_INPUT_PIXELS
  ) {
    throw new UnsupportedImageError();
  }

  return input;
}

async function transform(
  binding: ImagesBinding,
  input: Uint8Array,
  options: Transform,
  output: Output,
): Promise<Buffer> {
  const result = await binding.input(imageStream(input)).transform(options).output(output);
  const response = result.response();
  if (!response.ok) throw new Error("Image conversion failed.");
  return Buffer.from(await response.arrayBuffer());
}

export async function normalizeImage(
  input: Buffer,
  mode: ImageNormalizationMode,
): Promise<{ buffer: Buffer; extension: "png" | "webp"; contentType: string }> {
  const env = imageEnvironment();
  const source = await readImage(env, input);
  const logo = mode === "logo";
  const extension = logo ? "png" : "webp";
  const contentType = `image/${extension}` as const;
  const dimension = logo ? MAX_LOGO_DIMENSION : MAX_IMAGE_DIMENSION;

  return {
    buffer: await transform(
      env.HARLY_IMAGES,
      source,
      { width: dimension, height: dimension, fit: "scale-down", ...(logo && { trim: "color" }) },
      { format: contentType, ...(logo ? {} : { quality: 88 }), anim: false },
    ),
    extension,
    contentType,
  };
}

export async function convertEmailLogo(
  input: Buffer,
  inputMimeType: string,
  { format = "png", width = 400, height = 120, quality = 90 }: ConvertLogoOptions = {},
): Promise<{ buffer: Buffer; mimeType: string; extension: string }> {
  const env = imageEnvironment();
  const source = await readImage(env, input, inputMimeType);
  const mimeType = `image/${format}` as const;
  const output = { format: mimeType, quality, anim: false } as const;
  const dimensions = { width, height, fit: "scale-down" } as const;
  let buffer: Buffer;
  try {
    buffer = await transform(env.HARLY_IMAGES, source, { ...dimensions, trim: "color" }, output);
  } catch {
    // A flat logo can have no remaining pixels after trimming.
    buffer = await transform(env.HARLY_IMAGES, source, dimensions, output);
  }

  return { buffer, mimeType, extension: format === "jpeg" ? "jpg" : format };
}

export async function renderSvgToPng(svg: string): Promise<Buffer> {
  const bytes = await imageEnvironment().HARLY_RENDER_SVG(new TextEncoder().encode(svg), MAX_INPUT_PIXELS);
  return Buffer.from(bytes);
}

export async function readNativeUnicodeFont(): Promise<Uint8Array> {
  return imageEnvironment().HARLY_READ_FONT();
}
