"use client";

import { useEffect, useState } from "react";

/**
 * A value the server streams after the frame: `undefined` while it is on its
 * way, `null` when it could not be read. A newer promise (a refresh) keeps the
 * last value on screen until it answers. Nothing suspends or throws.
 */
export function useDeferred<T>(promise: PromiseLike<T | null>): T | null | undefined {
  const [value, setValue] = useState<T | null>();
  useEffect(() => {
    let current = true;
    promise.then(
      (next) => {
        if (current) setValue(next);
      },
      () => {
        if (current) setValue(null);
      },
    );
    return () => {
      current = false;
    };
  }, [promise]);
  return value;
}
