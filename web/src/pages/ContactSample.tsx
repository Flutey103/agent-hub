import { useState } from "react"
import { productName } from "../../../shared/brand"
import { ContactReview, type ReviewContact } from "@/components/contact-review"
import { PageHeader } from "@/components/ui-bits"
import { usePageTitle } from "@/lib/utils"

const submitted: ReviewContact[] = [
  { id: "c1", name: "Ada Lovelace", email: "ada@analytical.example", company: "Analytical Engines", role: "Mathematician", url: "https://www.linkedin.com/in/ada-lovelace", fit_reason: "Writes to technical buyers and already mentions the product category.", about: "Publishes a short note every Monday.", sources: ["https://example.com/ada"], decision: null },
  { id: "c2", name: "Grace Hopper", email: "grace@navy.example", company: "Navy", role: "Computer scientist", url: "https://example.com/grace", fit_reason: "Runs a team that buys developer tools.", about: "Asked publicly about compiler workflows.", sources: ["https://example.com/grace-talk"], decision: null },
  { id: "c3", name: "Katherine Johnson", email: "katherine@nasa.example", company: "NASA", role: "Research lead", url: "https://example.com/katherine", fit_reason: "Owns the research budget for a similar product.", about: null, sources: [], decision: null },
]

const reviewed: ReviewContact[] = [
  { ...submitted[0], decision: "accepted" },
  { ...submitted[1], decision: "rejected", decision_note: "Already a customer." },
  { ...submitted[2], decision: null },
]

const handed: ReviewContact[] = [
  { ...submitted[0], decision: "accepted", outcome: "done", outcome_note: "Created in HubSpot" },
  { ...submitted[2], decision: "accepted", outcome: "failed", outcome_note: "HubSpot rejected the email" },
]

export default function ContactSamplePage() {
  usePageTitle(`Contacts — ${productName}`)
  const view = new URLSearchParams(window.location.search).get("view") ?? "submitted"
  const [people, setPeople] = useState(view === "review" ? reviewed : view === "handoff" ? handed : submitted)
  const title = view === "handoff" ? "Add accepted contacts to the CRM" : view === "review" ? "Review the contacts" : "Research people to contact"
  const description = view === "handoff"
    ? "The next step receives only the accepted contacts, with each one marked done or failed."
    : view === "review"
      ? "Accept or reject each person. Continue treats anyone still pending as rejected."
      : "The assistant returned this contact list. Nothing is a lead until you accept it."
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={title} description={description} />
      <ContactReview
        contacts={people}
        mode={view === "handoff" ? "handoff" : view === "review" ? "review" : "submitted"}
        onDecide={(id, decision, note) => setPeople((current) => current.map((contact) => contact.id === id ? { ...contact, decision, decision_note: decision === "rejected" ? note ?? null : null } : contact))}
        onContinue={() => setPeople((current) => current.map((contact) => contact.decision ? contact : { ...contact, decision: "rejected" }))}
      />
    </div>
  )
}
