import { DEFAULT_TIMEZONE, type LoopSchedule, type ScheduleKind } from "../../../shared/loop-schedule"
import { Field, Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

const KINDS: { id: ScheduleKind; label: string }[] = [
  { id: "manual", label: "Manual" },
  { id: "hourly", label: "Hourly" },
  { id: "every_n_hours", label: "Every N hours" },
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "cron", label: "Custom cron" },
]

const ZONES = ["Europe/London", "Europe/Paris", "UTC", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Australia/Sydney"]

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
const DAY_LABEL = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

export function LoopScheduleForm({ value, onChange }: { value: LoopSchedule; onChange: (next: LoopSchedule) => void }) {
  const zones = ZONES.includes(value.timezone) ? ZONES : [value.timezone, ...ZONES]
  return (
    <div id="loop-schedule" className="space-y-3 rounded-lg border p-3">
      <div>
        <h2 className="text-sm font-medium">Schedule</h2>
        <p className="mt-1 text-xs text-muted-foreground">Times use this timezone. The default is Europe/London. A missed window starts once, not once per hour it was late.</p>
      </div>
      <Field label="When">
        <select
          className="h-11 w-full rounded-md border bg-background px-3 text-sm"
          value={value.kind}
          onChange={(event) => onChange({ ...value, kind: event.target.value as ScheduleKind })}
        >
          {KINDS.map((kind) => (
            <option key={kind.id} value={kind.id}>
              {kind.label}
            </option>
          ))}
        </select>
      </Field>
      {value.kind === "every_n_hours" ? (
        <Field label="Hours between runs">
          <Input
            type="number"
            min={1}
            max={23}
            value={value.interval ?? 2}
            onChange={(event) => onChange({ ...value, interval: Number(event.target.value) })}
          />
        </Field>
      ) : null}
      {value.kind === "daily" || value.kind === "weekly" ? (
        <Field label="Time">
          <Input type="time" value={value.time ?? "09:00"} onChange={(event) => onChange({ ...value, time: event.target.value })} />
        </Field>
      ) : null}
      {value.kind === "weekly" ? (
        <div>
          <div className="mb-1.5 text-sm font-medium">Days</div>
          <div className="flex flex-wrap gap-2">
            {DAY_ORDER.map((day) => {
              const selected = (value.days ?? []).includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={selected}
                  className={cn("min-h-11 min-w-11 rounded-md border px-3 text-sm", selected && "border-foreground bg-accent")}
                  onClick={() => {
                    const days = new Set(value.days ?? [])
                    if (days.has(day)) days.delete(day)
                    else days.add(day)
                    onChange({ ...value, days: [...days] })
                  }}
                >
                  {DAY_LABEL[day]}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
      {value.kind === "cron" ? (
        <Field label="Cron" hint="Five fields: minute hour day month weekday. Example: 0 9 * * 1">
          <Input value={value.cron ?? ""} onChange={(event) => onChange({ ...value, cron: event.target.value })} placeholder="0 9 * * 1" spellCheck={false} />
        </Field>
      ) : null}
      <Field label="Timezone">
        <select
          className="h-11 w-full rounded-md border bg-background px-3 text-sm"
          value={value.timezone || DEFAULT_TIMEZONE}
          onChange={(event) => onChange({ ...value, timezone: event.target.value })}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </Field>
    </div>
  )
}
