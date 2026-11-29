import { cn } from "@/lib/utils"

export function ActivateSwitch({
  active,
  disabled,
  onChange,
}: {
  active: boolean
  disabled?: boolean
  onChange: (active: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      disabled={disabled}
      onClick={() => onChange(!active)}
      className="inline-flex min-h-11 items-center gap-3 rounded-md border px-3 text-sm disabled:opacity-50"
    >
      <span className={cn("relative h-6 w-11 shrink-0 rounded-full", active ? "bg-foreground" : "bg-muted")}>
        <span className={cn("absolute top-0.5 size-5 rounded-full bg-background shadow", active ? "left-5" : "left-0.5")} />
      </span>
      {active ? "Active" : "Inactive"}
    </button>
  )
}
