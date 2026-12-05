import { readFile } from "node:fs/promises";
import path from "node:path";

const FONT_FILE = path.join("fonts", "NotoSans-Variable.ttf");

/**
 * Where the font can live: next to this module when it runs from source (dev
 * and tests), and under the app directory in the standalone server. There
 * `__dirname` is the bundled chunk directory, which has no fonts, while the
 * server runs with the app directory (apps/web) as its working directory and
 * the build traces the font to src/lib/esign/native/fonts (next.config.ts).
 */
const FONT_PATHS = [
  path.join(__dirname, FONT_FILE),
  path.join(process.cwd(), "src", "lib", "esign", "native", FONT_FILE),
];

export async function readNativeUnicodeFont(): Promise<Uint8Array> {
  let lastError: unknown;
  for (const fontPath of FONT_PATHS) {
    try {
      return await readFile(fontPath);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
