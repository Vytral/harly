/**
 * An on/off choice about the form itself. A switch rather than a checkbox: the
 * checkboxes of this page are things the person agrees to or answers.
 */
export function SwitchRow({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="group flex min-h-11 w-full items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--board-primary)]"
    >
      <span
        aria-hidden
        className="flex h-6 w-10 shrink-0 items-center rounded-full bg-zinc-300 p-0.5 group-aria-checked:justify-end group-aria-checked:bg-[var(--board-primary)] dark:bg-zinc-700"
      >
        <span className="size-5 rounded-full bg-white" />
      </span>
      <span>{children}</span>
    </button>
  );
}
