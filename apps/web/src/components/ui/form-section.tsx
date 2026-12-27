"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";

import { useDeclaredShortcut } from "@/components/dashboard/shortcuts/useShortcut";
import { eventKey } from "@/components/dashboard/shortcuts/matcher";
import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { FormFooter } from "@/components/ui/form-footer";

/** What a form would send, as one comparable string. */
export function formSnapshot(data: Iterable<[string, FormDataEntryValue]>): string {
  return JSON.stringify(
    [...data].map(([name, value]) =>
      typeof value === "string" ? [name, value] : [name, value.name, value.size, value.lastModified],
    ),
  );
}

/**
 * Whether the form differs from how it was first seen. `reset` restores the
 * form's default values; `markSaved` takes the current values as the new
 * starting point, after a successful save.
 */
export function useDirtyForm(ref: RefObject<HTMLFormElement | null>): {
  dirty: boolean;
  reset(): void;
  markSaved(): void;
} {
  const [dirty, setDirty] = useState(false);
  const baseline = useRef<{ form: HTMLFormElement; snapshot: string } | null>(null);

  const check = useCallback(() => {
    const current = baseline.current;
    if (current) setDirty(formSnapshot(new FormData(current.form)) !== current.snapshot);
  }, []);

  // No dependency list: the form may mount after this component.
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    if (baseline.current?.form !== form) {
      baseline.current = { form, snapshot: formSnapshot(new FormData(form)) };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Deferred: custom controls update their hidden input after the event.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(check);
    };
    const events = ["input", "change", "click", "reset"] as const;
    for (const type of events) form.addEventListener(type, later);
    const observer = new MutationObserver(later);
    observer.observe(form, { subtree: true, childList: true, attributeFilter: ["value", "checked"] });
    later();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      for (const type of events) form.removeEventListener(type, later);
    };
  });

  return {
    dirty,
    reset: () => ref.current?.reset(),
    markSaved: () => {
      const form = ref.current;
      if (!form) return;
      baseline.current = { form, snapshot: formSnapshot(new FormData(form)) };
      setDirty(false);
    },
  };
}

type Guard = {
  register(id: string, dirty: boolean): void;
  confirmDiscard(): Promise<boolean>;
};

const UnsavedChangesContext = createContext<Guard | null>(null);

/** One "leave without saving?" guard for every dirty section on the page. */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<string>>(() => new Set());
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(dirtyIds.size > 0);
  const register = useCallback((id: string, dirty: boolean) => {
    setDirtyIds((current) => {
      if (current.has(id) === dirty) return current;
      const next = new Set(current);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  return (
    <UnsavedChangesContext.Provider value={{ register, confirmDiscard }}>
      {children}
      <UnsavedChangesDialog {...discardDialogProps} />
    </UnsavedChangesContext.Provider>
  );
}

/** For editors that are not a `FormSection`. Needs the provider. */
export function useRegisterDirty(dirty: boolean): void {
  const register = useContext(UnsavedChangesContext)?.register;
  const id = useId();
  useEffect(() => {
    register?.(id, dirty);
    return () => register?.(id, false);
  }, [register, id, dirty]);
}

/** Ask before a programmatic exit (`router.push`), which no link click covers. */
export function useConfirmDiscard(): () => Promise<boolean> {
  const guard = useContext(UnsavedChangesContext);
  return guard?.confirmDiscard ?? (() => Promise.resolve(true));
}

export type FormSectionProps = {
  /** Anchor used by settings search. */
  id: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  /** Called with the form's data; the form is never reset by React. */
  action?(formData: FormData): void;
  dirty: boolean;
  saving: boolean;
  onDiscard(): void;
  /** Shown above the footer. */
  error?: string;
  /** No footer, every control disabled. */
  readOnly?: boolean;
  formRef?: RefObject<HTMLFormElement | null>;
  children: ReactNode;
};

export function FormSection(props: FormSectionProps) {
  // Guarded even on a page that forgot the provider.
  if (useContext(UnsavedChangesContext)) return <Section {...props} />;
  return (
    <UnsavedChangesProvider>
      <Section {...props} />
    </UnsavedChangesProvider>
  );
}

function Section({
  id,
  title,
  description,
  icon,
  action,
  dirty,
  saving,
  onDiscard,
  error,
  readOnly = false,
  formRef,
  children,
}: FormSectionProps) {
  const t = useTranslations("ui.formSection");
  useRegisterDirty(dirty && !readOnly);
  useDeclaredShortcut("form.save");

  return (
    <Card id={id} role="region" aria-labelledby={`${id}-title`} className="scroll-mt-24 pb-0">
      <CardHeader
        icon={icon}
        title={
          <span id={`${id}-title`} tabIndex={-1} className="rounded outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
            {title}
          </span>
        }
      />
      <form
        ref={formRef}
        aria-busy={saving || undefined}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!saving && dirty && !readOnly) action?.(new FormData(event.currentTarget));
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.altKey || event.shiftKey || event.repeat) return;
          if (eventKey(event) !== "mod+s") return;
          // Never the browser's "Save page", even with nothing to save.
          event.preventDefault();
          if (dirty) event.currentTarget.requestSubmit();
        }}
      >
        <CardContent className="space-y-4">
          {/* The header truncates; the description may be long and must not. */}
          {description ? <p className="text-small text-soft-ink">{description}</p> : null}
          <fieldset disabled={readOnly} className="min-w-0 space-y-4">
            {children}
          </fieldset>
          {readOnly ? <p className="text-small text-soft-ink">{t("readOnly")}</p> : null}
        </CardContent>
        {error ? (
          <p role="alert" className="px-5 text-small font-medium text-danger-rust">
            {error}
          </p>
        ) : null}
        {readOnly ? (
          <div className="h-1" />
        ) : (
          <FormFooter onDiscard={onDiscard} dirty={dirty} saving={saving} saveType="submit" className="flex-wrap" />
        )}
      </form>
    </Card>
  );
}
