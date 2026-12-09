export const OUTPUT_KINDS = ["brief", "pdf", "docx", "csv", "checklist", "contacts"] as const

export type OutputKind = (typeof OUTPUT_KINDS)[number]

export const OUTPUT_LABEL: Record<OutputKind, string> = {
  brief: "Brief",
  pdf: "PDF",
  docx: "Word document",
  csv: "CSV",
  checklist: "Checklist",
  contacts: "Contacts",
}

/** One line in the return-type menu. The longer explanation stays under the field. */
export const OUTPUT_PICKER: Record<OutputKind, string> = {
  brief: "Brief",
  pdf: "PDF report",
  docx: "Word document",
  csv: "CSV",
  checklist: "Checklist",
  contacts: "Contacts",
}

export const OUTPUT_BLURB: Record<OutputKind, string> = {
  brief: "A short written answer in markdown. Files are optional.",
  pdf: "A PDF file plus a short summary.",
  docx: "A Word document plus a short summary.",
  csv: "A CSV file plus a short summary.",
  checklist: "A list of items for a person to pick from. An approval follows.",
  contacts: "People to reach out to. A person accepts or rejects each one, then the next step gets only the accepted contacts.",
}

export const OUTPUT_EXPECTATION: Record<OutputKind, string> = {
  brief: "Expected output: a written brief in markdown.",
  pdf: "Expected output: a PDF. Attach it with put_loop_file, and include a short summary.",
  docx: "Expected output: a Word document. Attach it with put_loop_file, and include a short summary.",
  csv: "Expected output: a CSV file. Attach it with put_loop_file, and include a short summary.",
  checklist: "Expected output: a checklist. Send the items with put_loop_checklist. Each item can include up to 4 images (PNG, JPEG, WebP, or GIF, 5 MB each) so a person can pick from the picture as well as the text.",
  contacts: "Expected output: a contact list. Send it with put_loop_contacts. Each contact needs a name and a valid email. Company, role, a LinkedIn or website URL, a short note, why they are a fit, and source URLs are optional. Do not include a postal address. A person accepts or rejects each contact. The next step receives only the accepted contacts.",
}

export interface OutputSpec {
  columns?: string[]
  min_items?: number
  max_items?: number
  pick?: "single" | "multi"
  allow_edits?: boolean
}

export interface PreviousOutput {
  kind: OutputKind
  text: string | null
  files: { id: string; name: string; content_type: string }[]
  items: { title: string; body: string; note: string | null; edited_title?: string | null; edited_body?: string | null; images?: PickedImage[] }[]
  contacts: ContactHandoff[]
}

export const BRIEF_MIN = 8
export const CHECKLIST_HARD_CAP = 50

/** Indexes of loop-builder steps that cannot be saved. */
export function invalidLoopStepIndexes(steps: { kind: string; title: string; agent_id?: string | null }[]): number[] {
  return steps.flatMap((step, index) => {
    if (!step.title.trim()) return [index]
    if (step.kind === "agent" && !step.agent_id) return [index]
    return []
  })
}

export function asKind(value: unknown): OutputKind {
  return OUTPUT_KINDS.includes(value as OutputKind) ? (value as OutputKind) : "brief"
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function normalizeSpec(kind: OutputKind, raw: unknown): OutputSpec {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (kind === "csv") {
    const columns = Array.isArray(source.columns) ? source.columns.map((column) => String(column).trim()).filter(Boolean).slice(0, 40) : []
    return columns.length ? { columns } : {}
  }
  if (kind === "contacts") {
    const min = clamp(Number(source.min_items ?? 1), 1, CHECKLIST_HARD_CAP)
    let max = clamp(Number(source.max_items ?? 25), 1, CHECKLIST_HARD_CAP)
    if (max < min) max = min
    return { min_items: min, max_items: max }
  }
  if (kind === "checklist") {
    const min = clamp(Number(source.min_items ?? 1), 1, CHECKLIST_HARD_CAP)
    let max = clamp(Number(source.max_items ?? 20), 1, CHECKLIST_HARD_CAP)
    if (max < min) max = min
    return {
      min_items: min,
      max_items: max,
      pick: source.pick === "single" ? "single" : "multi",
      allow_edits: source.allow_edits === true,
    }
  }
  return {}
}

export function missingOutputMessage(kind: OutputKind): string {
  if (kind === "pdf") return "This step needs a PDF. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "docx") return "This step needs a Word document. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "csv") return "This step needs a CSV file. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "checklist") return "This step needs a checklist. Send items with put_loop_checklist, or call release_task with a reason."
  if (kind === "contacts") return "This step needs contacts. Send them with put_loop_contacts, or call release_task with a reason."
  return `This step needs a written brief of at least ${BRIEF_MIN} characters.`
}

export interface PickedImage {
  url: string
  alt: string
}

export interface PickedItem {
  title: string
  body: string
  note: string | null
  images?: PickedImage[]
}

/** Lines under "Previous output: the picked checklist items." Title and body already include edits. */
export function picksFromBrief(brief: string): PickedItem[] {
  const marker = "Previous output: the picked checklist items."
  const at = brief.indexOf(marker)
  if (at === -1) return []
  const items: PickedItem[] = []
  for (const line of brief.slice(at + marker.length).split("\n")) {
    const image = line.match(/^ {2}Image: (\S+)(?: \| (.*))?$/)
    if (image) {
      const last = items.at(-1)
      if (!last) continue
      last.images = [...(last.images ?? []), { url: image[1], alt: image[2] ?? "" }]
      continue
    }
    if (!line.startsWith("- ")) {
      if (items.length) break
      continue
    }
    const text = line.slice(2)
    const split = text.indexOf(": ")
    let title = text
    let rest = ""
    if (split !== -1) {
      title = text.slice(0, split)
      rest = text.slice(split + 2)
    }
    let note: string | null = null
    const noted = rest.match(/ \(([^)]*)\)$/)
    if (noted) {
      note = noted[1]
      rest = rest.slice(0, -noted[0].length)
    }
    items.push({ title, body: rest, note })
  }
  return items
}

/** Drop an Approval block whose text is already in Earlier steps. */
export function dedupeBrief(brief: string): string {
  const marker = "--- Earlier steps ---"
  const at = brief.indexOf(marker)
  if (at === -1) return brief
  const head = brief.slice(0, at + marker.length)
  const rest = brief.slice(at + marker.length).replace(/^\n/, "")
  const chunks = rest.split(/\n\n(?=Approval \d+\n)/)
  const seen = new Set<string>()
  const kept: string[] = []
  for (const chunk of chunks) {
    const text = chunk.trim()
    if (!text) continue
    const approval = text.match(/^Approval \d+\n([\s\S]*)$/)
    const summary = (approval ? approval[1] : text.replace(/^[^\n]*\n/, "")).trim()
    if (!summary || seen.has(summary)) continue
    seen.add(summary)
    kept.push(text)
  }
  return kept.length ? `${head}\n${kept.join("\n\n")}` : head
}

export interface ContactHandoff {
  id: string
  name: string
  email: string
  company: string | null
  role: string | null
  url: string | null
  about: string | null
  fit_reason: string | null
  sources: string[]
  outcome: "done" | "failed" | null
  outcome_note: string | null
}

export interface ContactDraft {
  name?: unknown
  email?: unknown
  company?: unknown
  role?: unknown
  url?: unknown
  about?: unknown
  fit_reason?: unknown
  sources?: unknown
}

export interface NormalizedContact {
  name: string
  email: string
  company: string | null
  role: string | null
  url: string | null
  about: string | null
  fit_reason: string | null
  sources: string[]
}

export interface ContactItemError {
  index: number
  email: string
  message: string
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTTP = /^https?:\/\/\S+$/i

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** One contact from an agent. Invalid rows come back as an error and are not stored. */
export function normalizeContact(raw: ContactDraft, index: number): { contact: NormalizedContact } | { error: ContactItemError } {
  const email = clip(raw.email, 200).toLowerCase()
  const name = clip(raw.name, 200)
  if (!name) return { error: { index, email, message: "Name is required." } }
  if (!EMAIL.test(email) || email.length > 200) return { error: { index, email, message: "Enter a valid email address." } }
  const url = clip(raw.url, 500)
  if (url && !HTTP.test(url)) return { error: { index, email, message: "The profile link must start with http:// or https://." } }
  const sources: string[] = []
  if (raw.sources != null) {
    if (!Array.isArray(raw.sources)) return { error: { index, email, message: "Source URLs must be a list." } }
    if (raw.sources.length > 8) return { error: { index, email, message: "A contact can have at most 8 source URLs." } }
    for (const source of raw.sources) {
      const link = clip(source, 500)
      if (!link) continue
      if (!HTTP.test(link)) return { error: { index, email, message: `Source URL is not a link: ${link}` } }
      sources.push(link)
    }
  }
  return {
    contact: {
      name,
      email,
      company: clip(raw.company, 200) || null,
      role: clip(raw.role, 200) || null,
      url: url || null,
      about: clip(raw.about, 2000) || null,
      fit_reason: clip(raw.fit_reason, 2000) || null,
      sources,
    },
  }
}

export function formatPrevious(output: PreviousOutput): string {
  if (output.kind === "contacts") {
    if (!output.contacts.length) return "Previous output: no contacts were accepted."
    return `Previous output: the accepted contacts.\n${output.contacts.map((contact) => {
      const who = [contact.company, contact.role].filter(Boolean).join(" · ")
      const lines = [`- ${contact.name} <${contact.email}>${who ? ` · ${who}` : ""}`]
      if (contact.fit_reason) lines.push(`  Fit: ${contact.fit_reason}`)
      if (contact.about) lines.push(`  About: ${contact.about}`)
      if (contact.url) lines.push(`  ${contact.url}`)
      for (const source of contact.sources) lines.push(`  Source: ${source}`)
      return lines.join("\n")
    }).join("\n")}`
  }
  if (output.kind === "checklist") {
    if (!output.items.length) return "Previous output: no items were picked."
    return `Previous output: the picked checklist items.\n${output.items.map((item) => {
      const line = `- ${item.title}${item.body ? `: ${item.body}` : ""}${item.note ? ` (${item.note})` : ""}`
      const images = (item.images ?? []).map((image) => `  Image: ${image.url}${image.alt ? ` | ${image.alt}` : ""}`).join("\n")
      return images ? `${line}\n${images}` : line
    }).join("\n")}`
  }
  if (output.kind === "brief") return output.text ? `Previous output:\n${output.text}` : "Previous output: no written brief."
  const names = output.files.map((file) => file.name).join(", ")
  const summary = output.text ? `\n${output.text}` : ""
  return `Previous output: ${names || "no file"}.${summary}`
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  const source = text.replace(/^\uFEFF/, "")
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === "\"" && source[index + 1] === "\"") {
        cell += "\""
        index += 1
      } else if (char === "\"") quoted = false
      else cell += char
      continue
    }
    if (char === "\"") {
      quoted = true
      continue
    }
    if (char === ",") {
      row.push(cell.trim())
      cell = ""
      continue
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1
      row.push(cell.trim())
      if (row.some((value) => value.length)) rows.push(row)
      row = []
      cell = ""
      continue
    }
    cell += char
  }
  row.push(cell.trim())
  if (row.some((value) => value.length)) rows.push(row)
  return rows
}
