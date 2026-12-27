import { notFound } from "next/navigation";

/** Unknown addresses answer inside the shell instead of with the public 404. */
export default function UnknownStaffPage() {
  notFound();
}
