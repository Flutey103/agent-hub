import { Link } from "react-router-dom"
import { parseInboxMarkdown, type InboxInline } from "../../../shared/inbox-summary"

function InlineText({ inlines }: { inlines: InboxInline[] }) {
  return inlines.map((item, index) => {
    if (item.type === "strong") return <strong key={index}>{item.text}</strong>
    if (item.type === "code") return <code key={index}>{item.text}</code>
    if (item.type === "link") {
      if (item.href.startsWith("/")) return <Link key={index} to={item.href}>{item.text}</Link>
      return <a key={index} href={item.href} target="_blank" rel="noreferrer">{item.text}</a>
    }
    return <span key={index}>{item.text}</span>
  })
}

/** Reading-pane markdown. Text is React children, so source HTML is not executed. */
export function InboxMarkdown({ source }: { source: string }) {
  const blocks = parseInboxMarkdown(source)
  return (
    <div className="markdown text-sm leading-6">
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          const Tag = `h${block.level}` as "h1" | "h2" | "h3"
          return <Tag key={index}><InlineText inlines={block.inlines} /></Tag>
        }
        if (block.type === "list") {
          const Tag = block.ordered ? "ol" : "ul"
          return (
            <Tag key={index}>
              {block.items.map((item, itemIndex) => <li key={itemIndex}><InlineText inlines={item} /></li>)}
            </Tag>
          )
        }
        if (block.type === "code") return <pre key={index}><code>{block.text}</code></pre>
        return <p key={index}><InlineText inlines={block.inlines} /></p>
      })}
    </div>
  )
}
