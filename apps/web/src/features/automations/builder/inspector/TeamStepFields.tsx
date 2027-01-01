"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { X } from "lucide-react";

import { isUnmatched } from "../../portability/incomplete";
import { builderFieldClass } from "../field-styles";
import { BuilderSelect } from "./BuilderSelect";
import { ScopedSearchSelect } from "./ScopedSearchSelect";

/** Several named members, stored as their user ids in order. */
export function MemberListField({
  label,
  value,
  members,
  onChange,
}: {
  label: string;
  value: unknown;
  members: { id: string; name: string; email?: string }[];
  onChange: (ids: string[]) => void;
}) {
  const t = useTranslations("features.automations.NodeInspector.team");
  const selected = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  // Names picked from a search beyond the first page of members.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const tp = useTranslations("features.automations.portability");
  const nameOf = (id: string) =>
    isUnmatched(id) ? tp("choose") : (members.find((member) => member.id === id)?.name ?? picked[id] ?? t("unknownMember"));

  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-medium text-foreground">{label}</span>
      {selected.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((id) => (
            <li key={id} className="flex max-w-full items-center gap-1 rounded-full bg-soft-kraft py-0.5 pl-2.5 pr-1 text-xs text-foreground">
              <span className="truncate">{nameOf(id)}</span>
              <button
                type="button"
                aria-label={t("removeMember", { name: nameOf(id) })}
                onClick={() => onChange(selected.filter((other) => other !== id))}
                className="flex size-6 items-center justify-center rounded-full hover:bg-pure-snow"
              >
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ScopedSearchSelect
        kind="members"
        value=""
        placeholder={t("addMember")}
        emptyLabel={t("addMember")}
        allowEmpty={false}
        initialItems={members.map((member) => ({ id: member.id, label: member.name, hint: member.email }))}
        onChange={(id, item) => {
          if (!id || selected.includes(id)) return;
          if (item) setPicked((names) => ({ ...names, [id]: item.label }));
          onChange([...selected, id]);
        }}
      />
    </div>
  );
}

export function InterviewTypeField({
  label,
  value,
  types,
  onChange,
}: {
  label: string;
  value: string;
  types: { id: string; name: string }[];
  onChange: (id: string) => void;
}) {
  const t = useTranslations("features.automations.NodeInspector.team");
  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-foreground">
        {label}
        <span className="ml-0.5 text-danger-rust">*</span>
      </span>
      {types.length === 0 ? (
        <p className="text-[11px] text-soft-ink">{t("noInterviewTypes")}</p>
      ) : (
        <BuilderSelect aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className={builderFieldClass()}>
          <option value="">{t("chooseInterviewType")}</option>
          {value && !types.some((type) => type.id === value) ? <option value={value}>{t("archivedInterviewType")}</option> : null}
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </BuilderSelect>
      )}
      <p className="mt-1 text-[11px] text-soft-ink">{t("schedulingHelp")}</p>
    </div>
  );
}
