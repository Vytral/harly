import { initWasm, Resvg, type ResvgRenderOptions } from "@resvg/resvg-wasm";
import svgWasm from "@resvg/resvg-wasm/index_bg.wasm";

import { MAX_IMAGE_DIMENSION } from "./image-processing-types";

let initialization: Promise<void> | undefined;

export async function renderWorkerSvg(
  input: Uint8Array,
  maxPixels: number,
  font: Uint8Array,
): Promise<Uint8Array> {
  initialization ??= initWasm(svgWasm);
  await initialization;

  const rasterOptions: ResvgRenderOptions = {
    font: {
      fontBuffers: [font],
      defaultFontFamily: "Noto Sans",
      sansSerifFamily: "Noto Sans",
      monospaceFamily: "Noto Sans",
    },
  };
  const original = new Resvg(input, rasterOptions);
  let fitTo: ResvgRenderOptions["fitTo"];
  try {
    const { width, height } = original;
    if (!width || !height || width * height > maxPixels) {
      throw new Error("The SVG has invalid dimensions or exceeds the allowed pixel count.");
    }
    if (Math.max(width, height) <= MAX_IMAGE_DIMENSION) {
      return asPng(original);
    }
    // Bound peak WASM memory. A larger raster would be downscaled by Images anyway.
    fitTo = { mode: width >= height ? "width" : "height", value: MAX_IMAGE_DIMENSION };
  } finally {
    original.free();
  }

  const scaled = new Resvg(input, { ...rasterOptions, fitTo });
  try {
    return asPng(scaled);
  } finally {
    scaled.free();
  }
}

function asPng(renderer: InstanceType<typeof Resvg>): Uint8Array {
  const image = renderer.render();
  try {
    return image.asPng();
  } finally {
    image.free();
  }
}
