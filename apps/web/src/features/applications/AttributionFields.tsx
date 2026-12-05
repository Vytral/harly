"use client";

import { useEffect, useState } from "react";

import {
  ATTRIBUTION_FIELD_PREFIX,
  attributionQuery,
} from "@/lib/application-attribution";

/**
 * Hidden fields with where the candidate came from: the tracking parameters
 * in the page address (carried here by the job page's Apply link) and, when
 * the candidate landed on the form directly, the external page they came
 * from. Read after mount because the referrer only exists in the browser.
 * Nothing is stored; the values are only sent with the application.
 */
export function AttributionFields() {
  const [fields, setFields] = useState<Array<[string, string]>>([]);

  useEffect(() => {
    const query = attributionQuery(
      new URLSearchParams(window.location.search),
      document.referrer || null,
      window.location.host,
    );
    // Reading the address and referrer is only possible after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFields([...new URLSearchParams(query).entries()]);
  }, []);

  return (
    <>
      {fields.map(([name, value]) => (
        <input key={name} type="hidden" name={`${ATTRIBUTION_FIELD_PREFIX}${name}`} value={value} />
      ))}
    </>
  );
}
