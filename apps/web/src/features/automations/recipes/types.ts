/** What the server sends the recipe dialog. Client-safe. */
import type { RecipeId } from "./catalog";

export type Missing = "email" | "chat" | "interviewType" | "permission";

export type Option = { id: string; label: string };

export type RecipeList = {
  recipes: Array<{ id: RecipeId; missing: Missing[] }>;
  jobs: Option[];
  members: Option[];
  interviewTypes: Option[];
};
