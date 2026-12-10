const ITEM_KEY = /^[\w:.-]{1,200}$/

/** Message URL under the inbox path. The key is one path segment. */
export function inboxMessagePath(inboxPath: string, itemKey: string): string {
  return `${inboxPath}/${encodeURIComponent(itemKey)}`
}

export function inboxMessageKey(param: string | undefined): string | null {
  if (!param) return null
  let key = param
  try {
    key = decodeURIComponent(param)
  } catch {
    return null
  }
  return ITEM_KEY.test(key) ? key : null
}

/** A phone opens a new history entry so Back returns to the list. Desktop replaces, so arrow keys do not pile up entries. */
export function inboxOpenMode(desktop: boolean): "push" | "replace" {
  return desktop ? "replace" : "push"
}

/** Back from a message opened in the inbox pops history. A direct link replaces onto the inbox so it does not bounce forward again. */
export function inboxBackAction(fromInbox: boolean): "back" | "replace" {
  return fromInbox ? "back" : "replace"
}
