import type { ComponentType } from "react";
import { FileSpreadsheet } from "lucide-react";

import { AshbyLogo, GreenhouseLogo, JoinLogo, LeverLogo, WorkableLogo } from "@/components/ui/icons/brands";

import type { ImportSourceKey } from "../types";

/** What each adapter in `sources/` really reads. Keys under `features.importRuns`. */
export type SourceMeta = {
  key: ImportSourceKey;
  logo: ComponentType<{ className?: string }>;
  /** Vendor name; CSV has a translated one. */
  name?: string;
  credentials: { key: string; secret: boolean }[];
  brings: string[];
  leavesOut: string[];
  /** The source's API no longer answers this importer. */
  unavailable?: boolean;
};

const NEVER = ["jobs", "stages", "history", "updates"];

export const SOURCES: SourceMeta[] = [
  { key: "csv", logo: FileSpreadsheet, credentials: [], brings: ["csvFields"], leavesOut: ["resumes", "extraColumns", ...NEVER] },
  {
    key: "ashby",
    logo: AshbyLogo,
    name: "Ashby",
    credentials: [{ key: "apiKey", secret: true }],
    brings: ["contact", "tags", "currentRole", "resumesOptional"],
    leavesOut: NEVER,
  },
  {
    key: "lever",
    logo: LeverLogo,
    name: "Lever",
    credentials: [{ key: "apiKey", secret: true }],
    brings: ["contact", "tags", "resumesOptional"],
    leavesOut: NEVER,
  },
  {
    key: "workable",
    logo: WorkableLogo,
    name: "Workable",
    credentials: [
      { key: "subdomain", secret: false },
      { key: "apiToken", secret: true },
    ],
    brings: ["contact", "tags", "career", "resumesOptional"],
    leavesOut: NEVER,
  },
  {
    key: "join",
    logo: JoinLogo,
    name: "JOIN",
    credentials: [{ key: "apiToken", secret: true }],
    brings: ["contact", "tags", "career"],
    leavesOut: ["resumes", ...NEVER],
  },
  { key: "greenhouse", logo: GreenhouseLogo, name: "Greenhouse", credentials: [], brings: [], leavesOut: [], unavailable: true },
];

export const sourceMeta = (key: string | undefined) => SOURCES.find((source) => source.key === key);
