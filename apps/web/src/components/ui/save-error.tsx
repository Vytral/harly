import { cn } from "@/lib/utils";

/** Why the last save never reached the server, next to its button. */
export function SaveError({
  failure,
  className,
}: {
  failure: { message: string } | null | undefined;
  className?: string;
}) {
  if (!failure) return null;
  return (
    <span role="alert" className={cn("block text-small font-medium text-danger-rust", className)}>
      {failure.message}
    </span>
  );
}
