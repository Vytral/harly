import { describe, expect, it } from "vitest";

import type { DraftContent } from "./content";
import {
  clearLocalDraft,
  isSentMarker,
  LOCAL_DRAFT_AUTO_MS,
  LOCAL_DRAFT_TTL_MS,
  markSent,
  readLocalDraft,
  setKeepingOff,
  writeLocalDraft,
  type DraftStore,
} from "./local";

function store() {
  const map = new Map<string, string>();
  const api: DraftStore & { map: Map<string, string> } = {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
  return api;
}

const content = (email?: string): DraftContent => ({
  fields: { firstName: "Sam", ...(email ? { email } : {}) },
  answers: {},
  education: [],
  experience: [],
  form: { questions: {}, required: [], consent: "" },
});

describe("the draft kept in the browser", () => {
  const written = (email?: string) => {
    const local = store();
    const session = store();
    writeLocalDraft(local, session, "k", { savedAt: 1000, content: content(email) });
    return { local, session };
  };

  it("comes back on its own only to the tab that wrote it, shortly after", () => {
    const { local, session } = written("a@example.test");
    expect(readLocalDraft(local, session, "k", 2000).mode).toBe("auto");
    expect(readLocalDraft(local, store(), "k", 2000).mode).toBe("ask");
    expect(readLocalDraft(local, session, "k", 1000 + LOCAL_DRAFT_AUTO_MS).mode).toBe("ask");
  });

  it("is dropped after seven days, or elsewhere when it has no address to ask for", () => {
    const old = written("a@example.test");
    expect(readLocalDraft(old.local, old.session, "k", 1000 + LOCAL_DRAFT_TTL_MS).mode).toBe("none");
    expect(old.local.map.size).toBe(0);
    const nameless = written();
    expect(readLocalDraft(nameless.local, store(), "k", 2000).mode).toBe("none");
    expect(nameless.local.map.size).toBe(0);
  });

  it("leaves nothing once sent, discarded or switched off", () => {
    for (const end of [markSent, clearLocalDraft, (l: DraftStore, s: DraftStore, k: string) => setKeepingOff(l, s, k, true)]) {
      const { local, session } = written("a@example.test");
      end(local, session, "k");
      expect(local.map.size).toBe(0);
    }
    expect(isSentMarker('{"sent":true}')).toBe(true);
    expect(isSentMarker("{")).toBe(false);
  });

  it("ignores storage that was tampered with or refuses to work", () => {
    const local = store();
    local.setItem("k", "not json");
    expect(readLocalDraft(local, store(), "k").mode).toBe("none");
    const broken: DraftStore = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readLocalDraft(broken, broken, "k").mode).toBe("none");
    expect(() => writeLocalDraft(broken, broken, "k", { savedAt: 1, content: content() })).not.toThrow();
  });
});
