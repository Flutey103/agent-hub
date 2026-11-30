/** Knowledge is stored once and referenced from many places. These helpers stay free of the database. */

export const GENERAL_TEMPLATES = [
  { title: "Company information", body: "# Company information\n\nWho we are, what we sell, and who we serve." },
  { title: "Instructions for agents", body: "# Instructions for agents\n\nHow assistants should work in this workspace." },
  { title: "Tone of voice", body: "# Tone of voice\n\nHow we sound. Short sentences. Plain words." },
  { title: "Key contacts", body: "# Key contacts\n\nName, role, and how to reach them." },
] as const

export const KNOWLEDGE_FILE_LIMIT = 3_000_000
export const KNOWLEDGE_MARKDOWN_LIMIT = 200_000
export const KNOWLEDGE_TOKEN_CAP = 6_000

export const ENTITY_TYPES = ["workspace", "board", "loop", "loop_step", "task"] as const
export type KnowledgeEntityType = (typeof ENTITY_TYPES)[number]
export type RetrievalMode = "always" | "on_demand"

const RANK: Record<KnowledgeEntityType, number> = {
  workspace: 0,
  board: 1,
  loop: 2,
  loop_step: 3,
  task: 4,
}

export interface KnowledgeAssociationInput {
  documentId: string
  entityType: KnowledgeEntityType
  entityId: string
  retrievalMode: RetrievalMode
  pinnedVersionId: string | null
}

export interface KnowledgeVersionInput {
  id: string
  documentId: string
  version: number
  markdown: string
  summary: string
  tokenCount: number
  status: "current" | "pending" | "rejected" | "superseded"
}

export interface KnowledgeDocumentInput {
  id: string
  title: string
  currentVersionId: string | null
}

export interface RequiredKnowledge {
  id: string
  title: string
  version: number
  content: string
}

export interface AvailableKnowledge {
  id: string
  title: string
  version: number
  summary: string
  token_count: number
  note?: string
}

export interface ResolvedKnowledge {
  required: RequiredKnowledge[]
  available: AvailableKnowledge[]
}

export function estimateTokens(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return Math.ceil(trimmed.length / 4)
}

/** Headings, then the first paragraphs. Editable afterwards. */
export function heuristicSummary(markdown: string): string {
  const lines = markdown.replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean)
  const headings = lines.filter((line) => line.startsWith("#")).slice(0, 4).map((line) => line.replace(/^#+\s*/, ""))
  const paragraphs = lines.filter((line) => !line.startsWith("#") && !line.startsWith("-") && !line.startsWith("*")).slice(0, 2)
  const summary = [...headings, ...paragraphs].join(" ").replace(/\s+/g, " ").trim()
  return (summary || "No summary yet.").slice(0, 500)
}

export function snippetAround(text: string, query: string): string {
  const haystack = text.replace(/\s+/g, " ").trim()
  const at = haystack.toLowerCase().indexOf(query.trim().toLowerCase())
  if (at < 0) return haystack.slice(0, 160)
  const start = Math.max(0, at - 40)
  const end = Math.min(haystack.length, at + query.trim().length + 80)
  return `${start > 0 ? "…" : ""}${haystack.slice(start, end)}${end < haystack.length ? "…" : ""}`
}

export interface DiffLine {
  kind: "same" | "add" | "remove"
  text: string
}

export function lineDiff(before: string, after: string): DiffLine[] {
  const left = before.replace(/\r/g, "").split("\n")
  const right = after.replace(/\r/g, "").split("\n")
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  let endLeft = left.length - 1
  let endRight = right.length - 1
  while (endLeft >= start && endRight >= start && left[endLeft] === right[endRight]) {
    endLeft -= 1
    endRight -= 1
  }
  const rows: DiffLine[] = []
  for (let index = 0; index < start; index += 1) rows.push({ kind: "same", text: left[index] ?? "" })
  for (let index = start; index <= endLeft; index += 1) rows.push({ kind: "remove", text: left[index] ?? "" })
  for (let index = start; index <= endRight; index += 1) rows.push({ kind: "add", text: right[index] ?? "" })
  for (let index = endLeft + 1; index < left.length; index += 1) rows.push({ kind: "same", text: left[index] ?? "" })
  return rows
}

export interface KnowledgeContext {
  workspaceId: string
  boardId?: string | null
  loopId?: string | null
  stepId?: string | null
  taskId?: string | null
}

function matches(association: KnowledgeAssociationInput, context: KnowledgeContext): boolean {
  if (association.entityType === "workspace") return association.entityId === context.workspaceId
  if (association.entityType === "board") return Boolean(context.boardId) && association.entityId === context.boardId
  if (association.entityType === "loop") return Boolean(context.loopId) && association.entityId === context.loopId
  if (association.entityType === "loop_step") return Boolean(context.stepId) && association.entityId === context.stepId
  return Boolean(context.taskId) && association.entityId === context.taskId
}

/** The closest reference wins the mode and the pin. A pinned version beats Latest. */
export function resolveKnowledge(input: {
  documents: KnowledgeDocumentInput[]
  versions: KnowledgeVersionInput[]
  associations: KnowledgeAssociationInput[]
  context: KnowledgeContext
  tokenCap?: number
}): ResolvedKnowledge {
  const cap = input.tokenCap ?? KNOWLEDGE_TOKEN_CAP
  const byDocument = new Map<string, KnowledgeAssociationInput>()
  for (const association of input.associations) {
    if (!matches(association, input.context)) continue
    const current = byDocument.get(association.documentId)
    if (!current || RANK[association.entityType] >= RANK[current.entityType]) byDocument.set(association.documentId, association)
  }
  const versions = new Map(input.versions.map((version) => [version.id, version]))
  const byDocVersions = new Map<string, KnowledgeVersionInput[]>()
  for (const version of input.versions) {
    const list = byDocVersions.get(version.documentId) ?? []
    list.push(version)
    byDocVersions.set(version.documentId, list)
  }
  const required: { rank: number; item: RequiredKnowledge; tokens: number; summary: string }[] = []
  const available: AvailableKnowledge[] = []
  for (const document of input.documents) {
    const association = byDocument.get(document.id)
    if (!association) continue
    const pinned = association.pinnedVersionId ? versions.get(association.pinnedVersionId) : null
    const current = document.currentVersionId ? versions.get(document.currentVersionId) : (byDocVersions.get(document.id) ?? []).find((version) => version.status === "current")
    const chosen = pinned && pinned.documentId === document.id ? pinned : current
    if (!chosen || chosen.status === "pending" || chosen.status === "rejected") continue
    if (association.retrievalMode === "always") {
      required.push({
        rank: RANK[association.entityType],
        tokens: chosen.tokenCount || estimateTokens(chosen.markdown),
        summary: chosen.summary,
        item: { id: document.id, title: document.title, version: chosen.version, content: chosen.markdown },
      })
    } else {
      available.push({ id: document.id, title: document.title, version: chosen.version, summary: chosen.summary, token_count: chosen.tokenCount })
    }
  }
  required.sort((left, right) => right.rank - left.rank)
  let used = 0
  const kept: RequiredKnowledge[] = []
  const overflow: AvailableKnowledge[] = []
  for (const item of required) {
    if (used + item.tokens > cap) {
      overflow.push({
        id: item.item.id,
        title: item.item.title,
        version: item.item.version,
        summary: item.summary,
        token_count: item.tokens,
        note: "Left out of required context because the always-include budget is full. Read it with read_knowledge.",
      })
    } else {
      used += item.tokens
      kept.push(item.item)
    }
  }
  return { required: kept, available: [...available, ...overflow] }
}

export function alwaysTokenTotal(items: { retrievalMode: RetrievalMode; tokenCount: number }[]): number {
  return items.filter((item) => item.retrievalMode === "always").reduce((sum, item) => sum + item.tokenCount, 0)
}
