export const DISPLAY_NAME_MAX = 80

export function cleanDisplayName(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

/** Null when the name is usable. Otherwise a short message. */
export function displayNameError(value: string): string | null {
  const name = cleanDisplayName(value)
  if (name.length < 1) return "Enter your name."
  if (name.length > DISPLAY_NAME_MAX) return "Name must be 80 characters or fewer."
  return null
}

export function nameFromEmail(email: string | null | undefined): string | null {
  const local = email?.split("@")[0]?.replace(/[._-]+/g, " ").trim()
  if (!local) return null
  return local.replace(/\b\w/g, (letter) => letter.toUpperCase())
}
