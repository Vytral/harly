import "server-only";

import type { PreparedSection } from "./prepare";
import type { PlannedFile } from "./files";
import { archiveLink, escapeHtml, htmlPage, renderFields } from "./render";
import { NEVER_INCLUDED, type OmissionReason } from "./sections";
import { zipWriter } from "./zip";

/** Entries read and written together, so memory does not grow with the candidate. */
export const ENTRY_BATCH = 200;

export type DocumentTranslator = (key: string, values?: Record<string, string | number>) => string;

export type ArchiveInput = {
  sections: PreparedSection[];
  /** Ids left out, by section. */
  omittedIds: ReadonlyMap<string, ReadonlySet<string>>;
  omittedByReason: ReadonlyMap<OmissionReason, number>;
  files: PlannedFile[];
  part: number;
  parts: number;
  scrub: (fields: Record<string, unknown>) => Record<string, unknown>;
  read: (storageKey: string) => Promise<Uint8Array>;
  t: DocumentTranslator;
  lang: string;
  header: {
    candidateName: string;
    workspaceName: string;
    preparedBy: string;
    preparedAt: Date;
    harlyVersion: string;
    applications: number;
  };
};

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2));
const text = (value: string) => new TextEncoder().encode(value);

export async function* archiveChunks(input: ArchiveInput): AsyncGenerator<Uint8Array> {
  const zip = zipWriter(input.header.preparedAt);
  const { t, part, parts } = input;
  const unread: string[] = [];

  for (const file of input.files.filter((item) => item.part === part)) {
    const bytes = file.storageKey ? await input.read(file.storageKey).catch(() => null) : null;
    if (bytes) yield* zip.entry(file.path, bytes);
    else unread.push(file.path);
  }

  const contents: { key: string; count: number; pages: string[] }[] = [];
  if (part === 1) {
    for (const section of input.sections) {
      const left = input.omittedIds.get(section.key);
      const ids = section.refs.map((row) => row.id).filter((id) => !left?.has(id));
      if (ids.length === 0) continue;
      const pages: string[] = [];
      for (let start = 0; start < ids.length; start += ENTRY_BATCH) {
        const number = String(start / ENTRY_BATCH + 1).padStart(3, "0");
        const entries = (await section.load(ids.slice(start, start + ENTRY_BATCH))).map((entry) => ({
          id: entry.id,
          fields: input.scrub(entry.fields),
          files: input.files
            .filter((file) => file.section === section.key && file.entryId === entry.id)
            .map((file) => ({ path: file.path, part: file.part })),
        }));
        yield* zip.entry(`data/${section.key}-${number}.json`, json(entries.map((entry) => ({ ...entry.fields, files: entry.files }))));
        const page = `sections/${section.key}-${number}.html`;
        const body = entries
          .map((entry) => {
            const attached = entry.files.map((file) =>
              file.part === 1
                ? archiveLink(`../${file.path}`, file.path)
                : escapeHtml(t("document.inPart", { path: file.path, part: file.part })),
            );
            return `<article>${renderFields(entry.fields)}${attached.length ? `<ul>${attached.map((item) => `<li>${item}</li>`).join("")}</ul>` : ""}</article>`;
          })
          .join("");
        const title = t(`sections.${section.key}`);
        yield* zip.entry(page, text(htmlPage({ lang: input.lang, title, body: `<h1>${escapeHtml(title)}</h1>${body}` })));
        pages.push(page);
      }
      contents.push({ key: section.key, count: ids.length, pages });
    }
  }

  const omitted = [...input.omittedByReason].map(([reason, count]) => ({ reason, count }));
  const manifest = {
    preparedAt: input.header.preparedAt.toISOString(),
    harlyVersion: input.header.harlyVersion,
    part,
    parts,
    filesNotRead: unread,
    ...(part === 1
      ? {
          workspace: input.header.workspaceName,
          candidate: input.header.candidateName,
          preparedBy: input.header.preparedBy,
          applications: input.header.applications,
          sections: contents.map(({ key, count }) => ({ key, count })),
          leftOutByReviewer: omitted,
          neverIncluded: NEVER_INCLUDED,
        }
      : {}),
  };
  yield* zip.entry(part === 1 ? "manifest.json" : `manifest-part-${part}.json`, json(manifest));

  const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
  const heading = (key: string) => `<h2>${escapeHtml(t(`document.${key}`))}</h2>`;
  const notRead = unread.length ? `${heading("filesNotRead")}${list(unread.map(escapeHtml))}` : "";
  const facts: [string, string][] = [
    ["candidate", input.header.candidateName],
    ["workspace", input.header.workspaceName],
    ["date", input.header.preparedAt.toISOString()],
    ["preparedBy", input.header.preparedBy],
    ["version", input.header.harlyVersion],
  ];
  const title = t("document.title");
  const body =
    part === 1
      ? `<h1>${escapeHtml(title)}</h1>` +
        renderFields(Object.fromEntries(facts.map(([key, value]) => [t(`document.${key}`), value]))) +
        heading("scope") +
        `<p>${escapeHtml(t("document.scopeText", { applications: input.header.applications }))}</p>` +
        (parts > 1 ? `<p>${escapeHtml(t("document.parts", { parts }))}</p>` : "") +
        heading("contents") +
        list(
          contents.map(
            (item) =>
              `${escapeHtml(t(`sections.${item.key}`))} (${item.count}): ${item.pages
                .map((page, index) => archiveLink(page, String(index + 1)))
                .join(" ")}`,
          ),
        ) +
        (omitted.length
          ? heading("leftOut") + list(omitted.map((item) => escapeHtml(`${t(`reasons.${item.reason}`)}: ${item.count}`)))
          : "") +
        heading("never") +
        list(NEVER_INCLUDED.map((key) => escapeHtml(t(`never.${key}`)))) +
        notRead
      : `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(t("document.partOf", { part, parts }))}</p>${notRead}`;
  yield* zip.entry("index.html", text(htmlPage({ lang: input.lang, title, body })));
  yield* zip.end();
}

/** Pulled chunk by chunk, so nothing is produced faster than it is sent. */
export function toStream(chunks: AsyncGenerator<Uint8Array>, done: () => Promise<void>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async pull(controller) {
      const next = await chunks.next();
      if (!next.done) return controller.enqueue(next.value);
      await done();
      controller.close();
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}
