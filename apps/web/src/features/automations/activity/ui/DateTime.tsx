import { ShortDate, ShortTime } from "@/lib/date-hydration";

export function DateTime({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      <ShortDate value={value} /> <ShortTime value={value} />
    </time>
  );
}
