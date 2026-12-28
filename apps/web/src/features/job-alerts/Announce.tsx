"use client";

import { useEffect, useState } from "react";

/**
 * A result that arrived with a navigation. A live region only announces what
 * changes inside it, so the text is put in after the region exists.
 */
export function Announce({ message, className }: { message: string; className?: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(message), 100);
    return () => window.clearTimeout(timer);
  }, [message]);
  return (
    <p role="status" className={className}>
      {shown}
    </p>
  );
}
