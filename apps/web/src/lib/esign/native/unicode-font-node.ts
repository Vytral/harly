import { readFile } from "node:fs/promises";
import path from "node:path";

const UNICODE_FONT_PATH = path.join(__dirname, "fonts", "NotoSans-Variable.ttf");

export function readNativeUnicodeFont(): Promise<Uint8Array> {
  return readFile(UNICODE_FONT_PATH);
}
