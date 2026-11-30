export function portalInterviewStatusLabel(
  status: "scheduled" | "completed" | "canceled" | "no_show",
): "Scheduled" | "Completed" | "Canceled" | "Missed" {
  if (status === "completed") return "Completed";
  if (status === "canceled") return "Canceled";
  if (status === "no_show") return "Missed";
  return "Scheduled";
}
