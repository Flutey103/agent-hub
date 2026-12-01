import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { demoConversationMessages, demoConversations, type DemoConversation, type DemoMessage } from "@/lib/demo-conversations"
import { usePreviewLock } from "@/lib/task-actions"
import { timeAgo } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

type Tab = "needs_person" | "in_progress" | "closed"

const TABS: { id: Tab; label: string }[] = [
  { id: "needs_person", label: "Needs a person" },
  { id: "in_progress", label: "In progress" },
  { id: "closed", label: "Closed" },
]

type Conversation = DemoConversation
type Message = DemoMessage

export default function ConversationsPage() {
  const { id } = useParams()
  usePageTitle(id ? `Conversation — ${productName}` : `Conversations — ${productName}`)
  return id ? <Thread id={id} /> : <List />
}

function useConversationLists() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["conversations", workspaceId, demo],
    queryFn: async () => {
      if (demo) {
        return {
          needs_person: demoConversations.filter((row) => row.needs_person),
          in_progress: demoConversations.filter((row) => !row.needs_person && (row.status === "awaiting_recipient" || row.status === "awaiting_initiator" || row.status === "open")),
          closed: demoConversations.filter((row) => row.status === "closed" || row.status === "declined"),
        }
      }
      return serverSend<{ needs_person: Conversation[]; in_progress: Conversation[]; closed: Conversation[] }>("GET", `/workspaces/${workspaceId}/conversations`)
    },
  })
}

function List() {
  const paths = usePaths()
  const lists = useConversationLists()
  const [tab, setTab] = useState<Tab>("needs_person")
  if (lists.isLoading) return <LoadingBlock />
  if (lists.error) return <ErrorText message={(lists.error as Error).message} />
  const rows = lists.data?.[tab] ?? []
  return (
    <div>
      <PageHeader title="Conversations" description="Assistants coordinate here only when there is a purpose. This is not a chat." />
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((item) => (
          <Button key={item.id} variant={tab === item.id ? "secondary" : "outline"} onClick={() => setTab(item.id)}>{item.label}</Button>
        ))}
      </div>
      {rows.length === 0 ? <EmptyState title="Nothing in this tab" body="When an assistant asks, delegates, or needs a decision, it shows up here." /> : (
        <div className="space-y-3">
          {rows.map((row) => (
            <Link key={row.id} to={paths.conversation(row.id)} className="block rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <TypeBadge type={row.type} />
                <h2 className="font-medium">{row.subject}</h2>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{row.initiator_name} to {row.recipient_name}</p>
              <p className="mt-2 text-sm">{row.expected_outcome}</p>
              <p className="mt-2 text-xs text-muted-foreground">{row.message_count} of {row.max_messages}{row.deadline_at ? ` · Due ${dueLabel(row.deadline_at)}` : ""}</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

function Thread({ id }: { id: string }) {
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const thread = useQuery({
    queryKey: ["conversation", workspaceId, id, demo],
    queryFn: async () => {
      if (demo) {
        const conversation = demoConversations.find((row) => row.id === id)
        if (!conversation) throw new Error("Conversation not found")
        return { conversation, messages: demoConversationMessages.filter((row) => row.conversation_id === id) }
      }
      return serverSend<{ conversation: Conversation; messages: Message[] }>("GET", `/workspaces/${workspaceId}/conversations/${id}`)
    },
  })
  if (thread.isLoading) return <LoadingBlock />
  if (thread.error || !thread.data) return <ErrorText message={(thread.error as Error)?.message ?? "Conversation not found"} />
  const { conversation, messages } = thread.data
  const pendingDelegate = conversation.type === "delegate" && conversation.status === "escalated" && !conversation.linked_task_id

  async function act(path: string, payload?: unknown, note?: string) {
    if (locked(note ?? "That change")) return
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/conversations/${id}/${path}`, payload)
      toast("Saved")
      setBody("")
      await qc.invalidateQueries({ queryKey: ["conversation", workspaceId, id] })
      await qc.invalidateQueries({ queryKey: ["conversations", workspaceId] })
    } catch (actionError) {
      setError((actionError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <Link to={paths.conversations} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">Conversations</Link>
      <PageHeader title={conversation.subject} description={`${conversation.initiator_name} to ${conversation.recipient_name}`} />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <TypeBadge type={conversation.type} />
        <span className="text-muted-foreground">Message {conversation.message_count} of {conversation.max_messages}</span>
        {conversation.deadline_at ? <span className="text-muted-foreground">Due {dueLabel(conversation.deadline_at)}</span> : null}
      </div>
      <section className="mb-4 rounded-lg border p-3">
        <h2 className="text-sm font-medium">Expected outcome</h2>
        <p className="mt-1 text-sm">{conversation.expected_outcome}</p>
      </section>
      {conversation.escalation_reason ? (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">{conversation.escalation_reason}</p>
      ) : null}
      <ol className="space-y-3">
        {messages.map((message) => (
          <li key={message.id} className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{message.sender_agent_id ? (message.sender_agent_id === conversation.initiator_agent_id ? conversation.initiator_name : conversation.recipient_name) : message.kind === "escalation" ? "Hub" : "You"} · {timeAgo(message.created_at)}</p>
            <p className="mt-2 text-sm whitespace-pre-wrap">{message.body}</p>
            {message.context_references.length ? (
              <ul className="mt-2 space-y-1 text-sm">
                {message.context_references.map((reference) => (
                  <li key={`${reference.type}-${reference.id}`}>
                    <ReferenceLink reference={reference} />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {conversation.status !== "closed" && conversation.status !== "declined" ? (
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void act("reply", { body }, "Replying")
          }}
        >
          <Textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder="Reply as yourself. This is added to the thread." maxLength={4000} />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
            <Button type="submit" className="w-full sm:w-auto" disabled={busy || !body.trim()}>Reply</Button>
            <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => void act("close", {}, "Closing")}>Close</Button>
            {conversation.type === "approve" && !conversation.decision ? (
              <>
                <Button type="button" className="w-full sm:w-auto" disabled={busy} onClick={() => void act("decision", { decision: "approved" }, "Approving")}>Approve</Button>
                <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => void act("decision", { decision: "declined" }, "Declining")}>Decline</Button>
              </>
            ) : null}
            {pendingDelegate ? <Button type="button" className="w-full sm:w-auto" disabled={busy} onClick={() => void act("allow-delegate", {}, "Allowing the delegation")}>Allow delegation</Button> : null}
          </div>
        </form>
      ) : null}
    </div>
  )
}

function dueLabel(iso: string): string {
  const delta = new Date(iso).getTime() - Date.now()
  if (delta <= 0) return timeAgo(iso)
  const hours = Math.max(1, Math.round(delta / 3_600_000))
  return hours < 48 ? `in ${hours}h` : new Date(iso).toLocaleString()
}

function TypeBadge({ type }: { type: string }) {
  return <span className="rounded-full bg-muted px-2 py-0.5 text-xs uppercase">{type}</span>
}

function ReferenceLink({ reference }: { reference: { type: string; id: string } }) {
  const paths = usePaths()
  const label = `${reference.type} ${reference.id}`
  if (reference.type === "knowledge") return <Link className="underline" to={paths.knowledgeDoc(reference.id)}>{label}</Link>
  if (reference.type === "task") return <Link className="underline" to={paths.task(reference.id)}>{label}</Link>
  if (reference.type === "loop_file") return <Link className="underline" to={paths.file(reference.id)}>{label}</Link>
  return <span>{label}</span>
}
