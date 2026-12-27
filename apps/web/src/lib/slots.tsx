import type { ComponentType, ReactNode } from "react";

/**
 * Typed static slot lists. A screen declares its regions, each section is one
 * file, and a list file registers them: adding a section never touches the
 * screen. Lists are plain arrays on purpose (no runtime registration), so the
 * set of sections is known at build time and type checked.
 */

/** A section of a client rendered screen: it renders from the screen's context. */
export type Slot<Region extends string, Context> = {
  /** Unique within its list; also the React key. */
  id: string;
  region: Region;
  /** Position within the region, ascending. Leave gaps between sections. */
  order: number;
  /** Permission and state rule. Omitted means always shown. */
  isVisible?: (context: Context) => boolean;
  Component: ComponentType<{ context: Context }>;
};

/** The visible sections of one region, in order, as elements. */
export function renderSlots<Region extends string, Context>(
  slots: readonly Slot<Region, Context>[],
  region: Region,
  context: Context,
): ReactNode[] {
  return slots
    .filter((slot) => slot.region === region && (slot.isVisible?.(context) ?? true))
    .sort((a, b) => a.order - b.order)
    .map(({ id, Component }) => <Component key={id} context={context} />);
}

/** A section of a server rendered screen, with an optional loader of its own. */
export type ServerSlot<Region extends string, Context> = {
  id: string;
  region: Region;
  order: number;
  /** Loads and renders the section, or null when it is not visible. */
  prepare: (context: Context) => Promise<ReactNode>;
};

/**
 * `isVisible` runs before `load`, so a hidden section costs no query. Use
 * `hasContent` for a rule that depends on what was loaded.
 */
export function defineServerSlot<Region extends string, Context, Data = undefined>(slot: {
  id: string;
  region: Region;
  order: number;
  isVisible?: (context: Context) => boolean;
  load?: (context: Context) => Promise<Data>;
  hasContent?: (data: Data, context: Context) => boolean;
  Component: ComponentType<{ context: Context; data: Data }>;
}): ServerSlot<Region, Context> {
  const { id, region, order, isVisible, load, hasContent, Component } = slot;
  return {
    id,
    region,
    order,
    async prepare(context) {
      if (isVisible && !isVisible(context)) return null;
      const data = (load ? await load(context) : undefined) as Data;
      if (hasContent && !hasContent(data, context)) return null;
      return <Component key={id} context={context} data={data} />;
    },
  };
}

/** Runs every loader in parallel; returns each region's sections in order. */
export async function prepareSlots<Region extends string, Context>(
  slots: readonly ServerSlot<Region, Context>[],
  context: Context,
): Promise<(region: Region) => ReactNode[]> {
  const ordered = [...slots].sort((a, b) => a.order - b.order);
  const nodes = await Promise.all(ordered.map((slot) => slot.prepare(context)));
  return (region) => nodes.filter((node, index) => ordered[index]!.region === region && node !== null);
}
