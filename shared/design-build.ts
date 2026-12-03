export const DESIGN_BUILD_LIMITS = {
  tokens: 500,
  components: 100,
  screens: 30,
  files: 200,
  bytes: 25 * 1024 * 1024,
  fontBytes: 1024 * 1024,
  imageBytes: 2 * 1024 * 1024,
  htmlBytes: 200 * 1024,
} as const

export const TOKEN_GROUPS = ["colour", "font", "spacing", "radius", "shadow", "motion", "other"] as const
export type TokenGroup = (typeof TOKEN_GROUPS)[number]

export interface ParsedToken {
  name: string
  value: string
  group: TokenGroup
}

const HTML_BANNED = /<script\b|<\/script>|javascript\s*:|\son[a-z]+\s*=|<\s*iframe\b|<\s*object\b|<\s*embed\b|<\s*link\b|<\s*meta\b/i

export function rejectActiveHtml(html: string, label: string): string {
  const text = html.trim()
  if (!text) throw designError(`${label} needs HTML.`)
  if (new TextEncoder().encode(text).byteLength > DESIGN_BUILD_LIMITS.htmlBytes) {
    throw designError(`${label} must be 200 KB or smaller.`)
  }
  if (HTML_BANNED.test(text)) {
    throw designError(`${label} must be static HTML. Scripts, event handlers, and embedded frames are rejected.`)
  }
  return text
}

export function parseGithubRepo(raw: string): { owner: string; name: string; url: string } {
  const text = raw.trim().replace(/\.git$/, "").replace(/\/+$/, "")
  const match = /^(?:https?:\/\/)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i.exec(text)
  if (!match) throw designError("Use a GitHub repo URL, like https://github.com/owner/repo.")
  return { owner: match[1], name: match[2], url: `https://github.com/${match[1]}/${match[2]}` }
}

export function cleanRepoPath(raw: string | null | undefined, label: string): string | null {
  const text = (raw ?? "").trim().replace(/^\/+|\/+$/g, "")
  if (!text) return null
  if (text.length > 200 || text.includes("..") || /[\s?#]/.test(text)) throw designError(`${label} must be a short path without spaces or "..".`)
  return text
}

export function tokenGroup(name: string): TokenGroup {
  const key = name.replace(/^--/, "").toLowerCase()
  if (key.startsWith("color") || key.startsWith("colour")) return "colour"
  if (key.startsWith("font") || key.startsWith("type") || key.startsWith("text") || key.startsWith("leading")) return "font"
  if (key.startsWith("space") || key.startsWith("gap") || key.startsWith("size")) return "spacing"
  if (key.startsWith("radius") || key.startsWith("rounded")) return "radius"
  if (key.startsWith("shadow")) return "shadow"
  if (key.startsWith("motion") || key.startsWith("duration") || key.startsWith("ease") || key.startsWith("transition")) return "motion"
  return "other"
}

export function parseDesignTokenInput(raw: unknown): ParsedToken[] {
  if (typeof raw === "string") return parseCssTokens(raw)
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    if (typeof record.css === "string") return parseCssTokens(record.css)
    if (Array.isArray(record.tokens)) return parseTokenList(record.tokens)
  }
  if (Array.isArray(raw)) return parseTokenList(raw)
  throw designError("Send CSS custom properties or a JSON list of { name, value }.")
}

function parseCssTokens(css: string): ParsedToken[] {
  const found: ParsedToken[] = []
  const pattern = /--([\w-]+)\s*:\s*([^;]+);/g
  for (const match of css.matchAll(pattern)) {
    const name = `--${match[1]}`
    const value = match[2].trim()
    if (!value || value.length > 400) continue
    found.push({ name, value, group: tokenGroup(name) })
  }
  if (!found.length) throw designError("No CSS custom properties were found. Use --name: value;")
  return dedupeTokens(found)
}

function parseTokenList(list: unknown[]): ParsedToken[] {
  const found: ParsedToken[] = []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const name = String(row.name ?? "").trim()
    const value = String(row.value ?? "").trim()
    if (!name || !value || name.length > 80 || value.length > 400) continue
    const group = TOKEN_GROUPS.includes(row.group as TokenGroup) ? (row.group as TokenGroup) : tokenGroup(name)
    found.push({ name: name.startsWith("--") ? name : `--${name}`, value, group })
  }
  if (!found.length) throw designError("Each token needs a name and a value.")
  return dedupeTokens(found)
}

function dedupeTokens(tokens: ParsedToken[]): ParsedToken[] {
  const map = new Map<string, ParsedToken>()
  for (const token of tokens) map.set(token.name, token)
  if (map.size > DESIGN_BUILD_LIMITS.tokens) {
    throw designError(`A version can hold ${DESIGN_BUILD_LIMITS.tokens} tokens. This list has ${map.size}.`)
  }
  return [...map.values()]
}

export function assertBuildReady(items: { kind: string; item_group?: string; data?: Record<string, unknown> }[]): void {
  const tokens = items.filter((item) => item.kind === "tokens")
  const colours = tokens.filter((item) => (item.item_group ?? item.data?.group) === "colour")
  const type = tokens.filter((item) => (item.item_group ?? item.data?.group) === "font")
  if (!colours.length) throw designError("Add at least one colour token before submitting.")
  if (!type.length) throw designError("Add at least one type token before submitting.")
  const components = items.filter((item) => item.kind === "component")
  if (components.length > DESIGN_BUILD_LIMITS.components) {
    throw designError(`A version can hold ${DESIGN_BUILD_LIMITS.components} components.`)
  }
  for (const component of components) {
    const data = component.data ?? {}
    const usage = String(data.usage ?? "").trim()
    const preview = String(data.preview ?? "").trim()
    const name = String(data.name ?? "A component")
    if (!usage) throw designError(`${name} needs a usage note.`)
    if (!preview) throw designError(`${name} needs a static preview.`)
  }
  const screens = items.filter((item) => item.kind === "screen")
  if (screens.length > DESIGN_BUILD_LIMITS.screens) throw designError(`A version can hold ${DESIGN_BUILD_LIMITS.screens} screens.`)
}

export function designBuildBrief(input: {
  agentName: string
  repoUrl: string
  branch: string | null
  folder: string | null
  coverage: string[]
  target: string
}): string {
  return [
    `Build a design system from ${input.repoUrl}.`,
    `Assistant: ${input.agentName}`,
    `Branch: ${input.branch ?? "the default branch"}`,
    `Folder: ${input.folder ?? "the repository root"}`,
    `Coverage: ${input.coverage.join(", ")}`,
    `Target: ${input.target}`,
    "This is a draft. It is not the default until a person approves it.",
    [
      "Steps:",
      "1. Read the repo. Do not execute JSX. Static previews only.",
      "2. put_design_tokens with CSS custom properties or a JSON list of { name, value }.",
      "3. put_design_asset for fonts (woff2, woff, ttf, up to 1 MB) and images or logos (up to 2 MB). SVGs are sanitised.",
      "4. put_design_card for guideline cards. Static HTML only, at most 200 KB, with a viewport and a group.",
      "5. put_design_component with a name, group, props, usage note, static preview, optional source text, and repo paths. Source text is stored and not executed.",
      "6. put_design_screen for UI-kit screens. Static HTML and a ui_kit name.",
      "7. put_design_guide with markdown.",
      "8. submit_design_build. Colour tokens and type tokens are required. Every component needs a usage note and a preview.",
    ].join("\n"),
    `Limits: ${DESIGN_BUILD_LIMITS.tokens} tokens, ${DESIGN_BUILD_LIMITS.components} components, ${DESIGN_BUILD_LIMITS.screens} screens, ${DESIGN_BUILD_LIMITS.files} files, and 25 MB per version.`,
    "Do not call upsert_design_system for this task. complete_task does not publish the draft.",
  ].join("\n\n")
}

export function designSrcdoc(input: { html: string; tokenCss: string; fontCss: string; origins: string[] }): string {
  const origins = [...new Set(input.origins.map((origin) => origin.trim()).filter(Boolean))].join(" ")
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${origins}; font-src data: ${origins}`
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${input.fontCss}\n${input.tokenCss}</style></head><body>${input.html}</body></html>`
}

export function designError(message: string): Error {
  const error = new Error(message)
  ;(error as Error & { status?: number }).status = 400
  return error
}
