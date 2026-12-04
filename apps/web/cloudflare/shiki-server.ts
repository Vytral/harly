// Code highlighting runs in a browser effect. Server rendering emits the
// component's plain-text fallback and does not load language grammars.
export async function codeToHtml(): Promise<string> {
  throw new Error("Syntax highlighting is only available in the browser.");
}
