import "server-only";

import type { PreparedSection } from "./prepare";
import type { PlannedFile } from "./files";
import { readAhead } from "./read-ahead";
import { ENTRY_BATCH, hashOf, sha256 } from "./hash";
import { archiveLink, escapeHtml, htmlPage, renderFields } from "./render";
import { NEVER_INCLUDED, type OmissionReason } from "./sections";
import { zipWriter } from "./zip";

/** Something was edited while the archive was being written: it is abandoned. */
export class ChangedSinceReview extends Error {}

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
  read: (storageKey: string) => Promise<Uint8Array | null>;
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

  const inPart = input.files.filter((item) => item.part === part);
  // Unreadable at review stays out: nobody saw it.
  unread.push(...inPart.filter((file) => !file.hash).map((file) => file.path));
  const readable = inPart.filter((file) => file.hash);
  for await (const [file, bytes] of readAhead(readable, (item) => item.size, (item) => input.read(item.storageKey))) {
    if (!bytes || sha256(bytes) !== file.hash) throw new ChangedSinceReview(file.section);
    yield* zip.entry(file.path, bytes);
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
        const batch = ids.slice(start, start + ENTRY_BATCH);
        const loaded = await section.load(batch);
        if (loaded.length !== batch.length || loaded.some((entry) => hashOf(entry.fields) !== section.hashes.get(entry.id))) {
          throw new ChangedSinceReview(section.key);
        }
        const entries = loaded.map((entry) => ({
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
              unread.includes(file.path)
                ? escapeHtml(t("document.fileNotRead", { path: file.path }))
                : file.part === 1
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
  // Said outside the document too, for whoever opens the files directly.
  yield* zip.entry(
    part === 1 ? "README.txt" : `README-part-${part}.txt`,
    text(`${t("document.readmeStart")}\n\n${t("document.savedAsText")}\n\n${t("document.asReceived")}\n`),
  );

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
        `<p>${escapeHtml(t("document.savedAsText"))}</p><p>${escapeHtml(t("document.asReceived"))}</p>` +
        heading("never") +
        list(NEVER_INCLUDED.map((key) => escapeHtml(t(`never.${key}`)))) +
        notRead
      : `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(t("document.partOf", { part, parts }))}</p>${notRead}`;
  yield* zip.entry("index.html", text(htmlPage({ lang: input.lang, title, body })));
  yield* zip.end();
}

/** Pulled chunk by chunk, so nothing is produced faster than it is sent. */
export function toStream(
  chunks: AsyncGenerator<Uint8Array>,
  done: () => Promise<void>,
  failed: (error: unknown) => Promise<void>,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (!next.done) return controller.enqueue(next.value);
        await done();
        controller.close();
      } catch (error) {
        await failed(error);
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}
