/**
 * The serialisable part of the catalogue, generated into `generated/client.ts`.
 * Client-safe: data only, no handlers, schemas or permissions.
 */
import type { ActionType, WorkflowEvent } from "../schema";
import type {
  ActionDefinition,
  ActionUi,
  FieldDefinition,
  TriggerDefinition,
} from "./define";

export type ClientAction = ActionUi & {
  type: ActionType;
  version: number;
  /** False for reserved types: never offered in the picker. */
  available: boolean;
  /** Successful simulation output; absent for reserved types. */
  fixture?: Readonly<Record<string, unknown>>;
  publish?: ActionDefinition["publish"];
  rejects?: ActionDefinition["rejects"];
};

/** Functions stay on the server: `generated/client.ts` is plain data. */
export type ClientTrigger = Omit<TriggerDefinition, "id" | "context" | "identity" | "sample"> & {
  id: WorkflowEvent;
};

export type ClientField = FieldDefinition;

export type CatalogDto = {
  actions: readonly ClientAction[];
  triggers: readonly ClientTrigger[];
  fields: readonly ClientField[];
};
