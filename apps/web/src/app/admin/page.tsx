import type { Route } from "next";
import { redirect } from "next/navigation";
import { NOINDEX_METADATA } from "@/lib/seo/noindex";

export const metadata = NOINDEX_METADATA;

export default function AdminPage() {
  redirect("/dashboard" as Route);
}
