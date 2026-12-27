/** Splits a reply body into what the sender wrote and the quoted history below it. */
export function splitQuoted(body: string): { main: string; quoted: string } {
  const lines = body.split("\n");
  const index = lines.findIndex(
    (line, i) =>
      (/^On .{5,200}wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim()) || /^>/.test(line)) && i > 0,
  );
  if (index < 1) return { main: body, quoted: "" };
  const main = lines.slice(0, index).join("\n").trimEnd();
  if (!main.trim()) return { main: body, quoted: "" };
  return { main, quoted: lines.slice(index).join("\n").trim() };
}
