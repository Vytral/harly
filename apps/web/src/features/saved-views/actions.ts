"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { createLogger } from "@/lib/logger";

import { requireViewActor } from "./actor";
import {
  SavedViewError,
  createSavedView,
  deleteSavedView,
  duplicateSavedView,
  setDefaultSavedView,
  updateSavedView,
  type ViewActor,
} from "./service";
import {
  SAVED_VIEW_ROUTES,
  SAVED_VIEW_SURFACES,
  type SavedViewErrorCode,
  type SavedViewSurface,
} from "./shared";

const log = createLogger("saved-views");

export type SavedViewResult = { success: true } | { success: false; error: SavedViewErrorCode };

const surface = z.enum(SAVED_VIEW_SURFACES);
const id = z.uuid();
const name = z.string().max(200);
const search = z.string().max(4000);

async function run<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  surfaceOf: (input: T) => SavedViewSurface,
  work: (actor: ViewActor, input: T) => Promise<unknown>,
): Promise<SavedViewResult> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { success: false, error: "invalid" };
  try {
    const listSurface = surfaceOf(parsed.data);
    await work(await requireViewActor(listSurface), parsed.data);
    revalidatePath(SAVED_VIEW_ROUTES[listSurface]);
    return { success: true };
  } catch (error) {
    if (error instanceof SavedViewError) return { success: false, error: error.reason };
    log.error(error, "Saved view action failed");
    return { success: false, error: "failed" };
  }
}

const own = (input: { surface: SavedViewSurface }) => input.surface;

export async function saveViewAction(input: {
  surface: SavedViewSurface;
  name: string;
  /** The current URL query string; only the list's filter params are kept. */
  search: string;
  shared: boolean;
}) {
  return run(z.object({ surface, name, search, shared: z.boolean() }), input, own, (actor, data) =>
    createSavedView(actor, data),
  );
}

export async function updateViewAction(input: {
  surface: SavedViewSurface;
  id: string;
  version: string;
  name?: string;
  search?: string;
  shared?: boolean;
}) {
  return run(
    z.object({
      surface,
      id,
      version: z.iso.datetime(),
      name: name.optional(),
      search: search.optional(),
      shared: z.boolean().optional(),
    }),
    input,
    own,
    (actor, data) => updateSavedView(actor, data),
  );
}

export async function duplicateViewAction(input: { surface: SavedViewSurface; id: string; name: string }) {
  return run(z.object({ surface, id, name }), input, own, (actor, data) => duplicateSavedView(actor, data));
}

export async function deleteViewAction(input: { surface: SavedViewSurface; id: string }) {
  return run(z.object({ surface, id }), input, own, (actor, data) => deleteSavedView(actor, data.id));
}

export async function setDefaultViewAction(input: { surface: SavedViewSurface; id: string | null }) {
  return run(z.object({ surface, id: id.nullable() }), input, own, (actor, data) =>
    setDefaultSavedView(actor, data),
  );
}
