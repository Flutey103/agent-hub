/** Short, plain inbox copy derived from a step's output. No model call. */

const WORD_CAP = 80
const BULLET_CAP = 5

export type InboxInline =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string }

export type InboxBlock =
  | { type: "heading"; level: 1 | 2 | 3; inlines: InboxInline[] }
  | { type: "paragraph"; inlines: InboxInline[] }
  | { type: "list"; ordered: boolean; items: InboxInline[][] }
  | { type: "code"; text: string }

export interface InboxSummary {
  headline: string
  bullets: string[]
  markdown: string
}

export function stripInboxMarkdown(source: string): string {
  return source
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)([\s\S]*?)\1/g, "$2")
    .replace(/[*_]+/g, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** A short plain note for the inbox. Null when the agent did not send one. */
export function cleanInboxSummary(value: unknown): string | null {
  if (value == null || value === "") return null
  if (typeof value !== "string") throw new Error("The inbox summary must be plain text.")
  const text = value.replace(/\s+/g, " ").trim()
  if (!text) return null
  if (text.length > 400) throw new Error("The inbox summary must be a short plain note, at most 400 characters.")
  if (/[#*_`[\]]/.test(text)) throw new Error("The inbox summary must be plain sentences, without markdown.")
  return text
}

export function inboxWordCount(source: string): number {
  const plain = stripInboxMarkdown(source)
  return plain ? plain.split(/\s+/).length : 0
}

function wordsOf(text: string): string[] {
  const plain = text.replace(/\s+/g, " ").trim()
  return plain ? plain.split(" ") : []
}

function clipWords(text: string, max: number): { text: string; used: number } {
  const all = wordsOf(text)
  if (all.length <= max) return { text: all.join(" "), used: all.length }
  if (max <= 0) return { text: "", used: 0 }
  return { text: `${all.slice(0, max).join(" ")}…`, used: max }
}

function sentences(text: string): string[] {
  return stripInboxMarkdown(text)
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

const LABEL = /^(?:tl;?\s*dr|tldr|summary)\b[:\-—]?\s*(.*)$/i

function tldrText(source: string): string | null {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const kept: string[] = []
  let capture = false
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line.trim())
    if (heading) {
      const label = LABEL.exec(heading[1].trim())
      if (label) {
        capture = true
        if (label[1].trim()) kept.push(label[1].trim())
        continue
      }
      if (capture) break
      continue
    }
    const inline = LABEL.exec(line.trim())
    if (!capture && inline) {
      capture = true
      if (inline[1].trim()) kept.push(inline[1].trim())
      continue
    }
    if (capture) kept.push(line)
  }
  const text = kept.join("\n").trim()
  return text || null
}

function outline(source: string): { headline: string; points: string[] } {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const headings: string[] = []
  const points: string[] = []
  let paragraph: string[] = []
  const flush = () => {
    const sentence = sentences(paragraph.join(" "))[0]
    paragraph = []
    if (sentence) points.push(sentence)
  }
  for (const line of lines) {
    const trimmed = line.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (heading) {
      flush()
      const label = stripInboxMarkdown(heading[1])
      if (label) headings.push(label)
      continue
    }
    const bullet = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(trimmed)
    if (bullet) {
      flush()
      const label = stripInboxMarkdown(bullet[1])
      if (label) points.push(label)
      continue
    }
    if (!trimmed) {
      flush()
      continue
    }
    paragraph.push(trimmed)
  }
  flush()
  if (headings.length) {
    return { headline: headings[0], points: [...headings.slice(1), ...points.filter((point) => point !== headings[0])] }
  }
  return { headline: points[0] ?? "Update", points: points.slice(1) }
}

function fit(headline: string, points: string[]): { headline: string; bullets: string[] } {
  let left = WORD_CAP
  const head = clipWords(headline, left)
  left -= head.used
  const bullets: string[] = []
  for (const point of points) {
    if (bullets.length >= BULLET_CAP || left <= 0) break
    const next = clipWords(point, left)
    if (!next.text) break
    bullets.push(next.text)
    left -= next.used
  }
  return { headline: head.text || "Update", bullets }
}

function fromBlock(text: string): { headline: string; points: string[] } {
  const bullets = bulletLines(text)
  if (bullets.length) return { headline: bullets[0] || "Update", points: bullets.slice(1) }
  const parts = sentences(text)
  return { headline: parts[0] || stripInboxMarkdown(text) || "Update", points: parts.slice(1) }
}

export function summarizeInboxOutput(source: string): InboxSummary {
  const focused = tldrText(source)
  const base = focused ? fromBlock(focused) : outline(source)
  const unique = base.points.filter((point, index) => point && point !== base.headline && base.points.indexOf(point) === index)
  const fitted = fit(base.headline, unique)
  const lines = [fitted.headline]
  if (fitted.bullets.length) {
    lines.push("", ...fitted.bullets.map((bullet) => `- ${bullet}`))
  }
  return { ...fitted, markdown: lines.join("\n") }
}

function bulletLines(source: string): string[] {
  return source
    .split("\n")
    .map((line) => /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(line.trim())?.[1] ?? "")
    .map((line) => stripInboxMarkdown(line))
    .filter(Boolean)
}

/** Full step output. Never the loop editor. Null when this message has no output to open. */
export function inboxOutputHref(input: { taskId?: string | null }): string | null {
  const taskId = input.taskId?.trim()
  if (!taskId) return null
  return `/tasks/${taskId}/output`
}

/** Summary markdown, plus the link to the full output when there is one. */
export function inboxMessageBody(source: string, href: string | null, options?: { link?: boolean }): string {
  const plain = stripInboxMarkdown(source)
  const alreadyShort = inboxWordCount(plain) <= WORD_CAP && !/^#{1,6}\s/m.test(source)
  if (alreadyShort && !options?.link) return source.trim()
  const summary = summarizeInboxOutput(source)
  if (!href) return summary.markdown
  return `${summary.markdown}\n\n[View full output](${href})`
}

/** What the reading pane shows. A stored summary is kept; a raw dump is shortened. */
export function displayInboxBody(body: string): string {
  if (/\[View full output]\(/.test(body) && inboxWordCount(body) <= WORD_CAP + 8) return body.trim()
  return inboxMessageBody(body, null)
}

export function safeInboxHref(href: string): string | null {
  const value = href.trim()
  if (/^https?:\/\//i.test(value)) return value
  if (/^mailto:[^\s]+$/i.test(value) && !/^mailto:javascript/i.test(value)) return value
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value
  return null
}

function inline(source: string): InboxInline[] {
  const inlines: InboxInline[] = []
  const pattern = /\[([^\]]+)]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g
  let cursor = 0
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > cursor) inlines.push({ type: "text", text: source.slice(cursor, index) })
    if (match[1] != null && match[2] != null) {
      const href = safeInboxHref(match[2])
      inlines.push(href ? { type: "link", text: match[1], href } : { type: "text", text: match[1] })
    } else if (match[3] != null) {
      inlines.push({ type: "strong", text: match[3] })
    } else if (match[4] != null) {
      inlines.push({ type: "code", text: match[4] })
    }
    cursor = index + match[0].length
  }
  if (cursor < source.length) inlines.push({ type: "text", text: source.slice(cursor) })
  return inlines.filter((item) => item.type !== "text" || item.text.length > 0)
}

export function parseInboxMarkdown(source: string): InboxBlock[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const blocks: InboxBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim().startsWith("```")) {
      const code: string[] = []
      index += 1
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        code.push(lines[index])
        index += 1
      }
      index += 1
      blocks.push({ type: "code", text: code.join("\n") })
      continue
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line.trim())
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length as 1 | 2 | 3, inlines: inline(heading[2]) })
      index += 1
      continue
    }
    if (/^[-*]\s+/.test(line.trim())) {
      const items: InboxInline[][] = []
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(inline(lines[index].trim().replace(/^[-*]\s+/, "")))
        index += 1
      }
      blocks.push({ type: "list", ordered: false, items })
      continue
    }
    if (/^\d+\.\s+/.test(line.trim())) {
      const items: InboxInline[][] = []
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(inline(lines[index].trim().replace(/^\d+\.\s+/, "")))
        index += 1
      }
      blocks.push({ type: "list", ordered: true, items })
      continue
    }
    if (!line.trim()) {
      index += 1
      continue
    }
    const paragraph: string[] = []
    while (index < lines.length && lines[index].trim() && !/^(#{1,3}\s|[-*]\s|\d+\.\s|```)/.test(lines[index].trim())) {
      paragraph.push(lines[index].trim())
      index += 1
    }
    blocks.push({ type: "paragraph", inlines: inline(paragraph.join(" ")) })
  }
  return blocks
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function inlinesHtml(inlines: InboxInline[]): string {
  return inlines.map((item) => {
    if (item.type === "strong") return `<strong>${escapeHtml(item.text)}</strong>`
    if (item.type === "code") return `<code>${escapeHtml(item.text)}</code>`
    if (item.type === "link") return `<a href="${escapeHtml(item.href)}">${escapeHtml(item.text)}</a>`
    return escapeHtml(item.text)
  }).join("")
}

/** HTML with escaped text and a fixed set of tags. Raw HTML in the source stays text. */
export function renderInboxMarkdown(source: string): string {
  return parseInboxMarkdown(source).map((block) => {
    if (block.type === "heading") return `<h${block.level}>${inlinesHtml(block.inlines)}</h${block.level}>`
    if (block.type === "list") {
      const tag = block.ordered ? "ol" : "ul"
      return `<${tag}>${block.items.map((item) => `<li>${inlinesHtml(item)}</li>`).join("")}</${tag}>`
    }
    if (block.type === "code") return `<pre><code>${escapeHtml(block.text)}</code></pre>`
    return `<p>${inlinesHtml(block.inlines)}</p>`
  }).join("")
}
