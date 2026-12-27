"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { testIntegrationAction } from "../actions";
import type { TestOutcome } from "../test-connection";

/** Runs the integration's check and says, in words, what came back. */
export function TestButton({ integration, name }: { integration: string; name: string }) {
  const t = useTranslations("features.integrationsHub");
  const [pending, start] = useTransition();
  const [result, setResult] = useState<TestOutcome | "failed" | null>(null);

  const run = () =>
    start(async () => {
      setResult(null);
      try {
        setResult(await testIntegrationAction(integration));
      } catch {
        setResult("failed");
      }
    });

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={run}
        disabled={pending}
        aria-label={t("testNamed", { name })}
      >
        {pending ? t("testing") : t("test")}
      </Button>
      {/* Always mounted, so a screen reader hears the answer arrive. */}
      <p role="status" className="basis-full text-small text-near-ink empty:hidden">
        {result ? t(`results.${result}`) : null}
      </p>
    </>
  );
}
