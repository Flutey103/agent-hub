import { RESPONSE_TYPES, isResponseType, responseType, type ResponseTypeId } from "./response-types.js"

/** Same types as a loop step. Plain text (brief) stays the default. */

export const TASK_RETURN_KINDS = RESPONSE_TYPES.map((type) => type.id) as readonly ResponseTypeId[]

export type TaskReturnKind = ResponseTypeId

export const TASK_RETURN_LABEL = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.label])) as Record<TaskReturnKind, string>

export const TASK_RETURN_BLURB = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.blurb])) as Record<TaskReturnKind, string>

export const TASK_CONTACTS_EXPECTATION = responseType("contacts").taskExpectation

export function taskReturnKind(value: unknown): TaskReturnKind {
  return isResponseType(value) ? value : "brief"
}

export function taskReturnExpectation(kind: TaskReturnKind): string {
  return responseType(kind).taskExpectation
}

export function contactsCsv(rows: { name: string; email: string; company?: string | null; role?: string | null; url?: string | null; about?: string | null; fit_reason?: string | null; sources?: string[] }[]): string {
  const header = ["name", "email", "company", "role", "url", "about", "fit_reason", "sources"]
  const lines = [header.join(",")]
  for (const row of rows) {
    lines.push([row.name, row.email, row.company ?? "", row.role ?? "", row.url ?? "", row.about ?? "", row.fit_reason ?? "", (row.sources ?? []).join(" ")].map(csvCell).join(","))
  }
  return lines.join("\n")
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, "\"\"")}"`
  return value
}
