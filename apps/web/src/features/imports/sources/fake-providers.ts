/**
 * Synthetic sources for tests, answering in the documented shapes of each API.
 * `junk` adds values of the wrong type around them, `loop` makes the listing
 * point back at itself and `html` answers like a proxy's error page.
 */
import { vi } from "vitest";

export type FakePerson = { id: number; first: string; last: string; email: string };

export const syntheticPeople = (count: number): FakePerson[] =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    first: "Synthetic",
    last: `Person${index + 1}`,
    email: `person-${index + 1}-${crypto.randomUUID().slice(0, 6)}@example.test`,
  }));

export const PROVIDERS = {
  ashby: { credentials: { apiKey: "k".repeat(32) } },
  lever: { credentials: { apiKey: "k".repeat(32) } },
  workable: { credentials: { subdomain: "demo", apiToken: "k".repeat(32) } },
  join: { credentials: { apiToken: "k".repeat(32) } },
  greenhouse: { credentials: { clientId: "client-id-synthetic", clientSecret: "k".repeat(32) } },
} satisfies Record<string, { credentials: Record<string, string> }>;

export type FakeOptions = { pageSize?: number; loop?: boolean; html?: boolean; junk?: boolean };

const json = (body: unknown, headers?: Record<string, string>) => new Response(JSON.stringify(body), { headers });

export function fakeProvider(source: keyof typeof PROVIDERS, people: FakePerson[], options: FakeOptions = {}) {
  const size = options.pageSize ?? 100;
  const junk = options.junk ? [null, 7, "text"] : [];
  const wrong = options.junk ? { emails: "x", links: 4, tags: {}, phones: true, socialLinks: "x", social_profiles: {}, skills: 9 } : {};
  const slice = (from: number) => people.slice(from, from + size);
  const following = (from: number) => (options.loop ? from : from + size);
  const more = (from: number) => options.loop || from + size < people.length;
  const byId = (id: string) => people.find((person) => String(person.id) === id)!;

  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (options.html) return new Response("<!doctype html><h1>Bad gateway</h1>");

    if (source === "ashby") {
      const body = JSON.parse(String(init.body)) as { id?: string; cursor?: string };
      if (url.pathname === "/candidate.list") {
        const from = Number(body.cursor ?? 0);
        return json({
          success: true,
          results: [...junk, ...slice(from).map((p) => ({ id: String(p.id) }))],
          moreDataAvailable: more(from),
          nextCursor: String(following(from)),
        });
      }
      const p = byId(body.id!);
      return json({ success: true, results: { ...wrong, id: String(p.id), name: `${p.first} ${p.last}`, primaryEmailAddress: { value: p.email } } });
    }

    if (source === "lever") {
      const from = Number(url.searchParams.get("offset") ?? 0);
      return json({
        data: [...junk, ...slice(from).map((p) => ({ ...wrong, id: `o${p.id}`, name: `${p.first} ${p.last}`, emails: [p.email] }))],
        hasNext: more(from),
        next: String(following(from)),
      });
    }

    if (source === "workable") {
      const id = /\/candidates\/([^/]+)$/.exec(url.pathname)?.[1];
      if (id) {
        const p = byId(id);
        return json({ candidate: { ...wrong, id, firstname: p.first, lastname: p.last, email: p.email } });
      }
      const from = Number(url.searchParams.get("since_id") ?? 0);
      return json({
        candidates: [...junk, ...slice(from).map((p) => ({ id: String(p.id) }))],
        paging: more(from) ? { next: `https://demo.workable.com/spi/v3/candidates?limit=100&since_id=${following(from)}` } : {},
      });
    }

    if (source === "greenhouse") {
      if (url.host === "auth.greenhouse.io") return json({ token_type: "Bearer", access_token: "synthetic-token", expires_in: 3600 });
      if (url.pathname !== "/v3/candidates") return json(junk);
      const from = Number(url.searchParams.get("cursor") ?? 0);
      return json(
        [
          ...junk,
          ...slice(from).map((p) => ({
            ...wrong,
            id: p.id,
            first_name: p.first,
            last_name: p.last,
            email_addresses: [...junk, { value: p.email, type: "personal" }],
          })),
        ],
        more(from) ? { link: `<https://harvest.greenhouse.io/v3/candidates?cursor=${following(from)}>; rel="next"` } : undefined,
      );
    }

    // JOIN pages by number and always asks for 50.
    const page = Number(url.searchParams.get("page"));
    const full = 50;
    const records = people.map((p) => ({ ...wrong, id: p.id, candidate: { id: `c${p.id}`, firstName: p.first, lastName: p.last, email: p.email } }));
    // A source that ignores `page` sends the same full page for ever.
    if (options.loop) return json(Array.from({ length: full }, (_, i) => records[i % records.length]));
    return json([...junk, ...records.slice((page - 1) * full, page * full)]);
  });
}
