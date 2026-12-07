export const OUTPUT_KINDS = ["brief", "pdf", "docx", "csv", "checklist"] as const

export type OutputKind = (typeof OUTPUT_KINDS)[number]

export const OUTPUT_LABEL: Record<OutputKind, string> = {
  brief: "Brief",
  pdf: "PDF",
  docx: "Word document",
  csv: "CSV",
  checklist: "Checklist",
}

/** One line in the return-type menu. The longer explanation stays under the field. */
export const OUTPUT_PICKER: Record<OutputKind, string> = {
  brief: "Brief",
  pdf: "PDF report",
  docx: "Word document",
  csv: "CSV",
  checklist: "Checklist",
}

export const OUTPUT_BLURB: Record<OutputKind, string> = {
  brief: "A short written answer in markdown. Files are optional.",
  pdf: "A PDF file plus a short summary.",
  docx: "A Word document plus a short summary.",
  csv: "A CSV file plus a short summary.",
  checklist: "A list of items for a person to pick from. An approval follows.",
}

export const OUTPUT_EXPECTATION: Record<OutputKind, string> = {
  brief: "Expected output: a written brief in markdown.",
  pdf: "Expected output: a PDF. Attach it with put_loop_file, and include a short summary.",
  docx: "Expected output: a Word document. Attach it with put_loop_file, and include a short summary.",
  csv: "Expected output: a CSV file. Attach it with put_loop_file, and include a short summary.",
  checklist: "Expected output: a checklist. Send the items with put_loop_checklist. Each item can include up to 4 images (PNG, JPEG, WebP, or GIF, 5 MB each) so a person can pick from the picture as well as the text.",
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

export function formatPrevious(output: PreviousOutput): string {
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
