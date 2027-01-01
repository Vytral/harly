"use client";

import { Children, isValidElement, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isUnmatched } from "../../portability/incomplete";

type OptionProps = { value: string; disabled?: boolean; label?: string; children: ReactNode };

function renderOptions(children: ReactNode, encode: (value: string) => string): ReactNode {
  return Children.toArray(children).map((child) => {
    if (!isValidElement<OptionProps>(child)) return null;
    if (child.type === "optgroup") {
      return (
        <SelectGroup key={child.props.label}>
          <SelectLabel className="text-xs font-semibold uppercase tracking-wider">{child.props.label}</SelectLabel>
          {renderOptions(child.props.children, encode)}
        </SelectGroup>
      );
    }
    return <SelectItem key={child.props.value} value={encode(child.props.value)} disabled={child.props.disabled} className="whitespace-normal text-xs">{child.props.children}</SelectItem>;
  });
}

/** Small adapter for the editor's existing option declarations. Values stay domain values. */
export function BuilderSelect({ value, onChange, children, className, ...accessibility }: {
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const t = useTranslations("features.automations.portability");
  const encode = (value: string) => `option:${value}`;
  // What an import could not fill reads as still to be chosen.
  const missing = isUnmatched(value);
  return (
    <Select value={missing ? "" : encode(value)} onValueChange={(value) => onChange({ target: { value: value.slice(7) } })}>
      <SelectTrigger className={className} disabled={accessibility.disabled} {...accessibility}><SelectValue placeholder={missing ? t("choose") : undefined} /></SelectTrigger>
      <SelectContent position="popper" className="max-w-[min(420px,calc(100vw-24px))]">
        {renderOptions(children, encode)}
      </SelectContent>
    </Select>
  );
}
