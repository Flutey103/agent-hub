const ALLOWED_EXACT = new Set(["/home", "/login", "/knowledge", "/settings"])

/** Same-origin path only. Anything else becomes /home. */
export function safeNext(raw: string | null | undefined, origin?: string): string {
  if (!raw) return "/home"
  let value = raw.trim()
  if (!value || value.length > 300) return "/home"
  try {
    value = decodeURIComponent(value)
  } catch {
    return "/home"
  }
  if (origin && (value.startsWith(`${origin}/`) || value === origin)) {
    value = value.slice(origin.length) || "/"
  }
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("://") || value.includes("@")) return "/home"
  const path = value.split("?")[0]?.split("#")[0] ?? ""
  if (path === "/invite/accept") {
    const id = new URLSearchParams(value.slice(value.indexOf("?") + 1)).get("invite")
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return "/home"
    return `/invite/accept?invite=${id}`
  }
  if (ALLOWED_EXACT.has(path) && !value.includes("?")) return path
  return "/home"
}
