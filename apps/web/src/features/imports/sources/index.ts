import "server-only";

import type { ImportSourceKey } from "../types";
import { ashbySource } from "./ashby";
import { greenhouseSource } from "./greenhouse";
import { joinSource } from "./join";
import { leverSource } from "./lever";
import type { SourceAdapter } from "./types";
import { workableSource } from "./workable";

/** CSV has no adapter: its rows arrive from the browser. */
export const SOURCE_ADAPTERS: Record<Exclude<ImportSourceKey, "csv">, SourceAdapter> = {
  ashby: ashbySource,
  greenhouse: greenhouseSource,
  join: joinSource,
  lever: leverSource,
  workable: workableSource,
};
