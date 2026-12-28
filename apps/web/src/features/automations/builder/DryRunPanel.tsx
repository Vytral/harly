"use client";

import { useMemo, useState, useTransition } from "react";
import {
  Play,
  RotateCcw,
  Loader2,
  FileCode,
  Info,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";

import type { Trigger } from "../schema";
import type { DryRunScenario } from "../builder-data";
import type { TestInput } from "../explain/dry-run";
import { testWorkflowAction } from "../explain/server-actions";
import type { TestResult } from "../explain/types";
import { PastEventPicker } from "../explain/ui/PastEventPicker";
import { TestResultView } from "../explain/ui/TestResultView";
import type { WorkflowGraphV2 } from "../definition/schema-v2";
import { outputPorts } from "../definition/ports";
import { BuilderSelect } from "./inspector/BuilderSelect";
import { builderFieldClass } from "./field-styles";
import type { JsonValue } from "../definition/schema-v2";
import {
  defaultSimulationFixture,
  type SimulationPreset,
} from "../runtime/simulation-fixtures";
import type { NodeOutcome } from "../runtime/advance";
import { parseWebhookSimulationPayload } from "../webhook-simulation";
import { actionMeta, triggerMeta, type BuilderT } from "./catalog";
import { ScopedSearchSelect } from "./inspector/ScopedSearchSelect";

/**
 * The Test tab's panel: tests the draft or the published version against a past
 * event, a candidate or sample data, and shows what each step would do and why.
 */
export function DryRunPanel({
  trigger,
  graph,
  candidates,
  workflowId,
  hasPublished = false,
  webhookEndpoints,
  preview,
  onScenarioChange,
}: {
  trigger: Trigger;
  graph: WorkflowGraphV2;
  workflowId?: string;
  hasPublished?: boolean;
  webhookEndpoints: Array<{
    id: string;
    name: string;
    enabled: boolean;
    payloadSchema: Record<string, unknown>;
  }>;
  candidates: Array<{ id: string; name: string; email: string }>;
  preview: (input: { trigger: Trigger; candidateId?: string }) => Promise<{
    ok: boolean;
    error?: string;
    payload?: Record<string, unknown>;
  }>;
  onScenarioChange?: (scenario: DryRunScenario) => void;
}) {
  const [pending, startRun] = useTransition();
  const t = useTranslations("features.automations.dryRunPanel");
  const te = useTranslations("features.automations.explain");
  const tl = useTranslations("labels.automations");
  const [candidateId, setCandidateId] = useState(candidates[0]?.id ?? "");
  const [definition, setDefinition] = useState<"draft" | "published">("draft");
  const [subject, setSubject] = useState<"event" | "candidate" | "sample">(candidates.length ? "candidate" : "sample");
  const [eventId, setEventId] = useState("");
  const [webhookPayloadText, setWebhookPayloadText] = useState("{}\n");
  const [webhookPayloadError, setWebhookPayloadError] = useState<string | null>(
    null,
  );
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [scenario, setScenario] = useState<DryRunScenario>("success");
  const [startedAt, setStartedAt] = useState("");
  const [lastRunFingerprint, setLastRunFingerprint] = useState<string | null>(
    null,
  );

  const graphFingerprint = useMemo(
    () =>
      JSON.stringify({
        nodes: graph.nodes.map((n) => ({
          id: n.id,
          type: n.type,
          name: n.name,
          config: (n as Record<string, unknown>).config,
          tree: (n as Record<string, unknown>).tree,
        })),
        edges: graph.edges,
      }),
    [graph],
  );

  const fixtureNodes = useMemo(
    () =>
      graph.nodes.filter(
        (node) =>
          node.type === "action" ||
          node.type === "delay" ||
          node.type === "approval" ||
          node.type === "wait",
      ),
    [graph.nodes],
  );

  const [fixtureOverrides, setFixtureOverrides] = useState<
    Record<string, FixtureDraft | null>
  >({});

  const fixtures = useMemo(
    () =>
      Object.fromEntries(
        fixtureNodes.map((node) => [
          node.id,
          Object.hasOwn(fixtureOverrides, node.id)
            ? fixtureOverrides[node.id]
            : toFixtureDraft(node, scenario),
        ]),
      ),
    [fixtureNodes, fixtureOverrides, scenario],
  );

  const [fixtureError, setFixtureError] = useState<string | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const webhookTrigger = trigger.event === "webhook.received";
  const selectedEndpointId =
    typeof trigger.filter?.endpointId === "string"
      ? trigger.filter.endpointId
      : "";
  const selectedEndpoint = webhookEndpoints.find(
    (endpoint) => endpoint.id === selectedEndpointId,
  );

  const isGraphOutdated = Boolean(
    result && lastRunFingerprint && lastRunFingerprint !== graphFingerprint,
  );

  function handleRun() {
    let webhookPayload: Record<string, unknown> | undefined;
    if (webhookTrigger) {
      const parsedPayload = parseWebhookSimulationPayload(webhookPayloadText);
      if (!parsedPayload.valid) {
        setWebhookPayloadError(parsedPayload.error);
        setResult(null);
        return;
      }
      if (!selectedEndpoint) {
        setWebhookPayloadError(
          t("chooseEndpointTest"),
        );
        setResult(null);
        return;
      }
      webhookPayload = parsedPayload.payload;
    }
    const parsed = parseFixtureDrafts(t, tl, fixtureNodes, fixtures);
    if (parsed.error) {
      setFixtureError(parsed.error);
      setResult(null);
      return;
    }
    const virtualStart = startedAt ? new Date(startedAt) : null;
    if (virtualStart && !Number.isFinite(virtualStart.getTime())) {
      setFixtureError(t("invalidStart"));
      setResult(null);
      return;
    }
    let chosen: TestInput["subject"];
    if (webhookTrigger) chosen = { kind: "sample" };
    else if (subject === "event") {
      if (!eventId) return void setError(te("events.choose"));
      chosen = { kind: "event", id: eventId };
    } else if (subject === "candidate") chosen = { kind: "candidate", candidateId: candidateId || undefined };
    else chosen = { kind: "sample" };
    setWebhookPayloadError(null);
    setFixtureError(null);
    setError(null);
    startRun(async () => {
      setLastRunFingerprint(graphFingerprint);
      const response = await testWorkflowAction({
        workflowId,
        definition: definition === "published" ? { kind: "published" } : { kind: "draft", graph },
        subject: chosen,
        webhookPayload,
        scenario,
        fixtures: parsed.fixtures,
        startedAt: virtualStart?.toISOString(),
      });
      setResult(response.ok ? response.result : null);
      setError(response.ok ? null : response.error);
    });
  }

  function applyPreset(nextScenario: SimulationPreset) {
    setScenario(nextScenario);
    onScenarioChange?.(nextScenario);
    setFixtureError(null);
    setFixtureOverrides(
      Object.fromEntries(
        fixtureNodes.map((node) => [
          node.id,
          toFixtureDraft(node, nextScenario),
        ]),
      ),
    );
  }

  function handlePreview() {
    if (webhookTrigger) {
      const parsedPayload = parseWebhookSimulationPayload(webhookPayloadText);
      if (!parsedPayload.valid) {
        setWebhookPayloadError(parsedPayload.error);
        setPayload(null);
        return;
      }
      if (!selectedEndpoint) {
        setWebhookPayloadError(
          t("chooseEndpointPreview"),
        );
        setPayload(null);
        return;
      }
      setWebhookPayloadError(null);
      setPayload({
        eventId: "dry-run-event",
        endpointId: selectedEndpoint.id,
        externalEventId: "dry-run-event",
        payload: parsedPayload.payload,
      });
      return;
    }
    startRun(async () => {
      const r = await preview({
        trigger,
        candidateId: candidateId || undefined,
      });
      setPayload(
        r.ok
          ? (r.payload ?? null)
          : { error: r.error ?? t("previewFailed") },
      );
    });
  }

  return (
    <div className="space-y-4">
      {/* Test Setup Card */}
      <div className="rounded-2xl border border-border bg-pure-snow p-4 shadow-sm sm:p-5">
        <div className="space-y-1.5 text-sm">
          <p className="text-soft-ink">
            <span className="font-semibold text-foreground">{t("triggerLabel")}</span>{" "}
            {trigger.filter && Object.keys(trigger.filter).length > 0
              ? t("triggerWithFilters", { label: triggerMeta(trigger.event, tl).label })
              : triggerMeta(trigger.event, tl).label}
          </p>
          <p className="text-soft-ink">
            <span className="font-semibold text-foreground">{t("simulationLabel")}</span>{" "}
            {t("simulationDescription")}
          </p>
        </div>

        <div className="mt-4 space-y-3 border-t border-border pt-4">
          {hasPublished ? (
            <SegmentedControl
              aria-label={te("setup.definition")}
              value={definition}
              onValueChange={(next) => {
                setDefinition(next);
                setResult(null);
              }}
              options={[
                { value: "draft", label: te("setup.draft") },
                { value: "published", label: te("setup.published") },
              ]}
              className="sm:max-w-md"
            />
          ) : null}
          {webhookTrigger ? null : (
            <>
              <SegmentedControl
                aria-label={te("setup.subject")}
                value={subject}
                onValueChange={(next) => {
                  setSubject(next);
                  setResult(null);
                  setError(null);
                  setPayload(null);
                }}
                options={[
                  { value: "event", label: te("setup.event") },
                  { value: "candidate", label: te("setup.candidate") },
                  { value: "sample", label: te("setup.sample") },
                ]}
                className="sm:max-w-md"
              />
              {subject === "event" ? (
                <PastEventPicker key={trigger.event} event={trigger.event} value={eventId} onChange={setEventId} />
              ) : subject === "candidate" ? (
                <div className="max-w-md space-y-1">
                  <span className="block text-xs font-medium text-foreground">{t("testCandidate")}</span>
                  <ScopedSearchSelect
                    kind="candidates"
                    value={candidateId}
                    placeholder={t("mostRecentlyUpdated")}
                    emptyLabel={t("mostRecentlyUpdated")}
                    initialItems={candidates.map((candidate) => ({
                      id: candidate.id,
                      label: candidate.name,
                      hint: candidate.email,
                    }))}
                    onChange={(id) => setCandidateId(id)}
                  />
                </div>
              ) : (
                <p className="text-xs text-soft-ink">{te("setup.sampleHint")}</p>
              )}
            </>
          )}
        </div>

        {/* Action Controls Bar */}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <label className="flex items-center gap-2">
            <span className="shrink-0 text-xs font-medium text-soft-ink">{t("scenario")}</span>
            <BuilderSelect
              value={scenario}
              onChange={(event) =>
                applyPreset(event.target.value as DryRunScenario)
              }
              disabled={pending}
              className="rounded-lg border border-border bg-warm-paper px-2.5 py-1.5 text-xs text-foreground outline-none transition-colors duration-150 ease-out focus:border-foreground/40"
            >
              <option value="success">{t("scenarioSuccess")}</option>
              <option value="action_failure">{t("scenarioActionFailure")}</option>
              <option value="uncertain_wait">{t("scenarioUncertainWait")}</option>
            </BuilderSelect>
          </label>

          <div className="ms-auto flex flex-wrap items-center gap-2">
            {webhookTrigger || subject === "candidate" ? (
              <button
                type="button"
                onClick={handlePreview}
                disabled={pending || (webhookTrigger && !selectedEndpoint)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-soft-kraft transition-colors duration-150 disabled:opacity-50"
              >
                <FileCode className="size-3.5 text-soft-ink" />
                {webhookTrigger ? t("previewWebhook") : t("previewPayload")}
              </button>
            ) : null}

            <button
              type="button"
              onClick={handleRun}
              disabled={pending || (webhookTrigger && !selectedEndpoint)}
              className={cn(
                "inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-xs font-semibold shadow-sm transition-all duration-150 ease-out",
                pending
                  ? "bg-soft-kraft text-soft-ink"
                  : "bg-near-ink text-primary-foreground hover:bg-near-ink/90 active:scale-[0.98]",
              )}
            >
              {pending ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("simulating")}
                </>
              ) : (
                <>
                  <Play className="size-3.5 fill-current" />
                  {t("simulateWorkflow")}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Webhook Configuration Section if Webhook Trigger */}
        {webhookTrigger ? (
          <section className="mt-4 rounded-xl border border-border bg-soft-kraft/20 p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t("webhookBodyTitle")}
                </h3>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-soft-ink">
                  {t("webhookBodyDescription")}
                </p>
              </div>
              {selectedEndpoint ? (
                <span className="rounded-full border border-border bg-warm-paper px-2.5 py-1 text-xs text-soft-ink">
                  {t(selectedEndpoint.enabled ? "endpointActive" : "endpointDisabled", {
                    name: selectedEndpoint.name,
                  })}
                </span>
              ) : null}
            </div>
            {!selectedEndpoint ? (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-soft-ink"
              >
                {t("chooseEndpointAlert")}
              </p>
            ) : null}
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-foreground">
                {t("payloadJson")}
              </span>
              <textarea
                aria-label={t("webhookBodyAria")}
                aria-describedby="webhook-payload-help"
                value={webhookPayloadText}
                onChange={(event) => {
                  setWebhookPayloadText(event.target.value);
                  setWebhookPayloadError(null);
                  setPayload(null);
                }}
                disabled={pending}
                rows={6}
                spellCheck={false}
                className="w-full resize-y rounded-lg border border-border bg-warm-paper px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none transition-colors duration-150 ease-out focus:border-foreground/40 disabled:opacity-60"
              />
            </label>
            <p
              id="webhook-payload-help"
              className="mt-1 text-[11px] text-soft-ink"
            >
              {t("payloadHelp")}
            </p>
            {webhookPayloadError ? (
              <p
                role="alert"
                className="mt-2 rounded-lg border border-danger-rust/30 bg-danger-rust/5 px-3 py-2 text-xs text-danger-rust"
              >
                {webhookPayloadError}
              </p>
            ) : null}
            {selectedEndpoint ? (
              <details className="mt-3 rounded-lg border border-border bg-warm-paper/70 px-3 py-2">
                <summary className="cursor-pointer text-xs font-medium text-foreground">
                  {t("viewSchema")}
                </summary>
                <pre className="mt-2 max-h-48 overflow-auto text-[11px] leading-relaxed text-soft-ink">
                  {JSON.stringify(selectedEndpoint.payloadSchema, null, 2)}
                </pre>
              </details>
            ) : null}
          </section>
        ) : null}
      </div>

      {/* Outdated Revision Alert */}
      {isGraphOutdated ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-soft-ink"
        >
          <Info className="size-4 shrink-0 text-warning" />
          <span>
            {t("outdated")}
          </span>
        </div>
      ) : null}

      {error ? <Callout tone="danger" title={t("errorTitle")}>{error}</Callout> : null}
      {result ? <TestResultView result={result} /> : null}

      {/* Raw Payload Preview Output if triggered */}
      {payload && (
        <div className="rounded-2xl border border-border bg-pure-snow p-5 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-foreground">
              {t("evaluatedPayload")}
            </h4>
            <button
              type="button"
              onClick={() => setPayload(null)}
              className="text-xs text-soft-ink hover:text-foreground"
            >
              {t("dismiss")}
            </button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-warm-paper p-3 text-[11px] font-mono leading-relaxed text-soft-ink">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </div>
      )}

      {/* Advanced Test Settings (Collapsible) */}
      <details className="group rounded-2xl border border-border bg-soft-kraft/20 p-4 transition-all">
        <summary className="flex cursor-pointer select-none items-center justify-between text-xs font-semibold text-soft-ink hover:text-foreground">
          <div className="flex items-center gap-2">
            <span>{t("advancedSettings")}</span>
            <span className="rounded-full border border-border bg-warm-paper px-2 py-0.5 text-[10px] font-normal text-soft-ink">
              {t("advancedSettingsBadge")}
            </span>
          </div>
          <span className="text-[11px] text-soft-ink group-open:rotate-180 transition-transform duration-150">
            ▾
          </span>
        </summary>

        <div className="mt-4 space-y-4 border-t border-border pt-4">
          {/* Virtual Start Control */}
          <label className="flex flex-wrap items-center gap-2 text-xs font-medium text-soft-ink">
            {t("virtualStart")}
            <input
              type="datetime-local"
              value={startedAt}
              onChange={(event) => setStartedAt(event.target.value)}
              disabled={pending}
              className={builderFieldClass({
                compact: true,
                surface: "warm-paper",
              })}
            />
            <span className="font-normal text-quiet-mist">
              {t("virtualStartHelp")}
            </span>
          </label>

          {/* Step Outcomes & Fixture Responses */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t("stepOutcomes")}
                </h3>
                <p className="mt-0.5 text-xs text-soft-ink">
                  {t("stepOutcomesDescription")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => applyPreset("success")}
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-warm-paper px-2.5 py-1 text-xs font-medium text-soft-ink hover:bg-soft-kraft disabled:opacity-50"
              >
                <RotateCcw className="size-3" />
                {t("resetFixtures")}
              </button>
            </div>

            <div className="space-y-2">
              {fixtureNodes.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-4 text-xs text-soft-ink">
                  {t("noFixtureNodes")}
                </p>
              ) : (
                fixtureNodes.map((node) => (
                  <FixtureEditor
                    key={node.id}
                    node={node}
                    value={fixtures[node.id] ?? null}
                    disabled={pending}
                    onChange={(value) => {
                      setFixtureError(null);
                      setFixtureOverrides((current) => ({
                        ...current,
                        [node.id]: value,
                      }));
                    }}
                  />
                ))
              )}
            </div>

            {fixtureError && (
              <p
                role="alert"
                className="rounded-lg border border-danger-rust/30 bg-danger-rust/5 px-3 py-2 text-xs text-danger-rust"
              >
                {fixtureError}
              </p>
            )}
          </section>
        </div>
      </details>
    </div>
  );
}

type Translator = ReturnType<typeof useTranslations>;

type FixtureDraft = {
  status: NodeOutcome["status"];
  outputText: string;
  port: string;
  code: string;
  retryable: boolean;
  providerRef: string;
};

function toFixtureDraft(
  node: WorkflowGraphV2["nodes"][number],
  preset: SimulationPreset,
): FixtureDraft {
  const outcome = defaultSimulationFixture(node, preset);
  return {
    status: outcome.status,
    outputText:
      outcome.status === "succeeded"
        ? JSON.stringify(outcome.output, null, 2)
        : '{\n  "simulated": true\n}',
    port: outcome.status === "succeeded" ? (outcome.port ?? "") : "",
    code: outcome.status === "succeeded" ? "SIMULATED_FAILURE" : outcome.code,
    retryable: outcome.status === "failed" ? Boolean(outcome.retryable) : false,
    providerRef:
      outcome.status === "succeeded" || outcome.status === "failed"
        ? (outcome.providerRef ?? "")
        : "",
  };
}

function fixtureLabel(
  t: Translator,
  tl: BuilderT,
  node: WorkflowGraphV2["nodes"][number],
): string {
  if (node.name?.trim()) return node.name.trim();
  if (node.type === "action")
    return actionMeta(node.actionType, tl)?.label ?? node.actionType.replaceAll("_", " ");
  if (node.type === "wait")
    return node.kind === "document_package"
      ? t("documentPackage")
      : t("eventWait");
  if (node.type === "approval") return t("approval");
  return t("wait");
}

function parseFixtureDrafts(
  t: Translator,
  tl: BuilderT,
  nodes: WorkflowGraphV2["nodes"],
  drafts: Record<string, FixtureDraft | null>,
): { fixtures?: Record<string, NodeOutcome>; error?: string } {
  const result: Record<string, NodeOutcome> = {};
  for (const node of nodes) {
    const draft = drafts[node.id];
    if (!draft) continue;
    if (draft.status === "succeeded") {
      try {
        const output = JSON.parse(draft.outputText) as JsonValue;
        result[node.id] = {
          status: "succeeded",
          output,
          ...(draft.port ? { port: draft.port } : {}),
          ...(draft.providerRef.trim()
            ? { providerRef: draft.providerRef.trim() }
            : {}),
        };
      } catch {
        return {
          error: t("resultPayloadInvalid", { label: fixtureLabel(t, tl, node) }),
        };
      }
    } else if (draft.status === "failed") {
      if (!draft.code.trim())
        return { error: t("errorCodeMissing", { label: fixtureLabel(t, tl, node) }) };
      result[node.id] = {
        status: "failed",
        code: draft.code.trim(),
        retryable: draft.retryable,
        ...(draft.providerRef.trim()
          ? { providerRef: draft.providerRef.trim() }
          : {}),
      };
    } else {
      if (!draft.code.trim())
        return {
          error: t("uncertaintyCodeMissing", { label: fixtureLabel(t, tl, node) }),
        };
      result[node.id] = { status: "uncertain", code: draft.code.trim() };
    }
  }
  return { fixtures: result };
}

function FixtureEditor({
  node,
  value,
  disabled,
  onChange,
}: {
  node: WorkflowGraphV2["nodes"][number];
  value: FixtureDraft | null;
  disabled: boolean;
  onChange: (value: FixtureDraft | null) => void;
}) {
  const t = useTranslations("features.automations.dryRunPanel");
  const tl = useTranslations("labels.automations");
  const ports = outputPorts(node);
  const update = (patch: Partial<FixtureDraft>) =>
    onChange(value ? { ...value, ...patch } : toFixtureDraft(node, "success"));
  return (
    <div className="rounded-lg border border-border bg-pure-snow px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold capitalize text-foreground">
            {fixtureLabel(t, tl, node)}
          </p>
          <p className="mt-0.5 text-[11px] text-soft-ink">
            {t("simulatedResponse")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BuilderSelect
            value={value?.status ?? "missing"}
            onChange={(event) => {
              const status = event.target.value as
                | FixtureDraft["status"]
                | "missing";
              onChange(
                status === "missing"
                  ? null
                  : { ...(value ?? toFixtureDraft(node, "success")), status },
              );
            }}
            disabled={disabled}
            className={builderFieldClass({
              compact: true,
              surface: "warm-paper",
            })}
            aria-label={t("syntheticOutcome", { label: fixtureLabel(t, tl, node) })}
          >
            <option value="succeeded">{t("optionSucceeds")}</option>
            <option value="failed">{t("optionFails")}</option>
            <option value="uncertain">{t("optionUncertain")}</option>
            <option value="missing">{t("optionMissing")}</option>
          </BuilderSelect>
          <button
            type="button"
            onClick={() => onChange(null)}
            disabled={disabled || !value}
            className="text-[11px] font-medium text-soft-ink hover:text-danger-rust disabled:opacity-40"
          >
            {t("clear")}
          </button>
        </div>
      </div>
      {value?.status === "succeeded" ? (
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_180px]">
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-soft-ink">
              {t("resultPayload")}
            </span>
            <textarea
              value={value.outputText}
              onChange={(event) => update({ outputText: event.target.value })}
              disabled={disabled}
              rows={3}
              className="min-h-20 w-full resize-y rounded-lg border border-border bg-warm-paper px-2.5 py-2 font-mono text-[11px] text-foreground outline-none transition-colors duration-150 ease-out focus:border-foreground/40"
              spellCheck={false}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-soft-ink">
              {t("continueThrough")}
            </span>
            <BuilderSelect
              value={value.port}
              onChange={(event) => update({ port: event.target.value })}
              disabled={disabled}
              className={builderFieldClass({ surface: "warm-paper" })}
            >
              <option value="">{t("defaultSuccessPort")}</option>
              {ports.map((port) => (
                <option key={port} value={port}>
                  {port}
                </option>
              ))}
            </BuilderSelect>
          </label>
        </div>
      ) : value ? (
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-soft-ink">
              {value.status === "failed" ? t("errorCode") : t("uncertaintyCode")}
            </span>
            <input
              value={value.code}
              onChange={(event) => update({ code: event.target.value })}
              disabled={disabled}
              className={builderFieldClass({ surface: "warm-paper" })}
            />
          </label>
          {value.status === "failed" ? (
            <label className="flex items-end gap-2 pb-2 text-[11px] text-soft-ink">
              <input
                type="checkbox"
                checked={value.retryable}
                onChange={(event) =>
                  update({ retryable: event.target.checked })
                }
                disabled={disabled}
              />
              {t("retryable")}
            </label>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-warning">
          {t("missingFixture")}
        </p>
      )}
      {value && value.status !== "uncertain" && (
        <label className="mt-2 block">
          <span className="mb-1 block text-[11px] font-medium text-soft-ink">
            {t("providerReference")} <span className="font-normal">{t("optional")}</span>
          </span>
          <input
            value={value.providerRef}
            onChange={(event) => update({ providerRef: event.target.value })}
            disabled={disabled}
            placeholder={t("providerReferencePlaceholder")}
            className={builderFieldClass({
              compact: true,
              surface: "warm-paper",
            })}
          />
        </label>
      )}
    </div>
  );
}
