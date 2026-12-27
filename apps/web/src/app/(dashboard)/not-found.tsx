import type { Metadata } from "next";

import { StaffNotFound } from "@/components/dashboard/StaffNotFound";
import { pageTitle } from "@/lib/page-title";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.notFound");
}

export default function NotFound() {
  return <StaffNotFound search />;
}
