/** Return formats a person can ask for on a standalone task. Add a kind here to offer another format. */

export const TASK_RETURN_KINDS = ["brief", "contacts"] as const

export type TaskReturnKind = (typeof TASK_RETURN_KINDS)[number]

export const TASK_RETURN_LABEL: Record<TaskReturnKind, string> = {
  brief: "Plain text",
  contacts: "Contacts",
}

export const TASK_RETURN_BLURB: Record<TaskReturnKind, string> = {
  brief: "A written answer. The assistant finishes with a summary.",
  contacts: "A list of people. Each one needs a name and email. You accept or reject them, then copy or export the accepted ones. No postal address.",
}

export const TASK_CONTACTS_EXPECTATION =
  "Expected output: contacts. Send them with put_task_contacts. Each person needs a name and a valid email. Company, role, a LinkedIn or website URL, a short note, why they are a fit, and source URLs are optional. Do not include a postal address."

export function taskReturnKind(value: unknown): TaskReturnKind {
  return value === "contacts" ? "contacts" : "brief"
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
