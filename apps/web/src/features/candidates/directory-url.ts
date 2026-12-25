import { FILTER_ALL } from "@/components/ui/FilterPill";

/**
 * The candidates directory query string after one control changed. Changing a
 * filter or the text query starts again at page 1; the page buttons are the only
 * change that keeps the page they ask for. `query` is the live search text, so a
 * filter picked before the search was sent does not drop it.
 */
export function directorySearchParams(
  current: string,
  change: { key: string; value: string; query: string },
): string {
  const params = new URLSearchParams(current);
  const query = change.query.trim();
  const queryChanged = query !== (params.get("q") ?? "").trim();
  if (query) params.set("q", query);
  else params.delete("q");

  const { key, value } = change;
  if (key !== "q") {
    const isDefault =
      !value ||
      value === FILTER_ALL ||
      (key === "sort" && value === "recent") ||
      (key === "page" && Number(value) <= 1);
    if (isDefault) params.delete(key);
    else params.set(key, value);
  }
  if (key !== "page" || queryChanged) params.delete("page");
  return params.toString();
}
