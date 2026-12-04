export type ImageNormalizationMode = "logo" | "image";
export type ImageFormat = "png" | "jpeg" | "webp";

export const MAX_INPUT_PIXELS = 25_000_000;
export const MAX_LOGO_DIMENSION = 1_200;
export const MAX_IMAGE_DIMENSION = 2_400;

export class UnsupportedImageError extends Error {
  constructor() {
    super("The uploaded file is not a supported image.");
    this.name = "UnsupportedImageError";
  }
}

export type ConvertLogoOptions = {
  /** Target format for email compatibility */
  format?: ImageFormat;
  /** Maximum width in pixels (default: 400) */
  width?: number;
  /** Maximum height in pixels (default: 120) */
  height?: number;
  /** JPEG/WebP quality (1-100, default: 90) */
  quality?: number;
};
