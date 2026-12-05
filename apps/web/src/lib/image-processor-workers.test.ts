import { beforeEach, describe, expect, it, vi } from "vitest";

import { UnsupportedImageError } from "./image-processing-types";
import { convertEmailLogo, normalizeImage, renderSvgToPng } from "./image-processor-workers";

const { env, input, info, output, transform, renderSvg } = vi.hoisted(() => {
  const info = vi.fn();
  const input = vi.fn();
  const output = vi.fn();
  const transform = vi.fn();
  const renderSvg = vi.fn();
  const env = {
    HARLY_IMAGES: { info, input },
    HARLY_RENDER_SVG: renderSvg,
    HARLY_READ_FONT: async () => new Uint8Array([0, 1, 2]),
  };
  return { env, input, info, output, transform, renderSvg };
});

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

describe("Cloudflare image processing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    info.mockResolvedValue({ format: "image/png", width: 100, height: 50 });
    input.mockReturnValue({ transform });
    transform.mockReturnValue({ output });
    output.mockResolvedValue({ response: () => new Response("converted") });
    renderSvg.mockResolvedValue(Buffer.from("rasterized"));
  });

  it("checks the source area before a WebP transform", async () => {
    const source = Buffer.from("raster source");
    const result = await normalizeImage(source, "image");

    expect(result).toEqual({
      buffer: Buffer.from("converted"),
      contentType: "image/webp",
      extension: "webp",
    });
    expect(transform).toHaveBeenCalledWith({ width: 2400, height: 2400, fit: "scale-down" });
    expect(output).toHaveBeenCalledWith({ format: "image/webp", quality: 88, anim: false });

    info.mockResolvedValue({ format: "image/png", width: 6000, height: 5000 });
    await expect(normalizeImage(source, "image")).rejects.toBeInstanceOf(UnsupportedImageError);
    expect(input).toHaveBeenCalledTimes(1);
  });

  it("rasterizes SVG before asking the Images binding to transform it", async () => {
    const svg = Buffer.from('<?xml version="1.0"?><svg />');
    expect(await normalizeImage(svg, "logo")).toMatchObject({ extension: "png" });
    expect(renderSvg).toHaveBeenCalledWith(svg, 25_000_000);
    expect(info).not.toHaveBeenCalled();
    expect(transform).toHaveBeenCalledWith({
      width: 1200,
      height: 1200,
      fit: "scale-down",
      trim: "color",
    });
    expect(output).toHaveBeenCalledWith({ format: "image/png", anim: false });

    await expect(renderSvgToPng(svg.toString())).resolves.toEqual(Buffer.from("rasterized"));
  });

  it("retries a flat email logo without trimming", async () => {
    output.mockRejectedValueOnce(new Error("empty trimmed image"));

    await expect(convertEmailLogo(Buffer.from("logo"), "image/png", { format: "jpeg" }))
      .resolves.toMatchObject({ mimeType: "image/jpeg", extension: "jpg" });
    expect(transform).toHaveBeenNthCalledWith(2, { width: 400, height: 120, fit: "scale-down" });
  });
});
