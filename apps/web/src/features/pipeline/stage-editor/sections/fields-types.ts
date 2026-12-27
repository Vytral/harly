import type { ComponentType } from "react";

import type { EditorStage } from "../model";
import type { StageSettingPatch } from "./settings";

export type StageSectionProps = {
  jobId: string;
  stage: EditorStage;
  /** A save is running: disable the controls. */
  busy: boolean;
  /** The editor's one save. */
  onSave: (patch: StageSettingPatch) => void;
};

export type StageSection = {
  id: string;
  order: number;
  /** `inline` sits on the kind row; `block` gets a row of its own below it. */
  region: "inline" | "block";
  /** State rule. Opening the editor already requires `jobs:edit`. */
  isVisible?: (stage: EditorStage) => boolean;
  Component: ComponentType<StageSectionProps>;
};
