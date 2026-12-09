/** Every response type a loop step or a standalone task can ask for. */

export const RESPONSE_TYPES = [
  {
    id: "brief",
    label: "Brief",
    blurb: "A short written answer in markdown. Files are optional.",
    loopExpectation: "Expected output: a written brief in markdown.",
    taskExpectation: "Expected output: a written brief in markdown. Finish with complete_task.",
    loopTool: null,
    taskTool: null,
    review: "text",
    export: "none",
  },
  {
    id: "pdf",
    label: "PDF report",
    blurb: "A PDF file plus a short summary.",
    loopExpectation: "Expected output: a PDF. Attach it with put_loop_file, and include a short summary.",
    taskExpectation: "Expected output: a PDF. Attach it with put_task_file, and include a short summary in complete_task.",
    loopTool: "put_loop_file",
    taskTool: "put_task_file",
    review: "file",
    export: "file",
  },
  {
    id: "docx",
    label: "Word document",
    blurb: "A Word document plus a short summary.",
    loopExpectation: "Expected output: a Word document. Attach it with put_loop_file, and include a short summary.",
    taskExpectation: "Expected output: a Word document. Attach it with put_task_file, and include a short summary in complete_task.",
    loopTool: "put_loop_file",
    taskTool: "put_task_file",
    review: "file",
    export: "file",
  },
  {
    id: "csv",
    label: "CSV",
    blurb: "A CSV file plus a short summary.",
    loopExpectation: "Expected output: a CSV file. Attach it with put_loop_file, and include a short summary.",
    taskExpectation: "Expected output: a CSV file. Attach it with put_task_file, and include a short summary in complete_task.",
    loopTool: "put_loop_file",
    taskTool: "put_task_file",
    review: "file",
    export: "file",
  },
  {
    id: "checklist",
    label: "Checklist",
    blurb: "A list of items for a person to pick from. An approval follows.",
    loopExpectation: "Expected output: a checklist. Send the items with put_loop_checklist. Each item can include up to 4 images (PNG, JPEG, WebP, or GIF, 5 MB each) so a person can pick from the picture as well as the text.",
    taskExpectation: "Expected output: a checklist. Send the items with put_task_checklist. Each item needs an id and a title. A person then selects the items on the task.",
    loopTool: "put_loop_checklist",
    taskTool: "put_task_checklist",
    review: "checklist",
    export: "copy",
  },
  {
    id: "contacts",
    label: "Contacts",
    blurb: "People to reach out to. A person accepts or rejects each one, then the next step gets only the accepted contacts.",
    loopExpectation: "Expected output: a contact list. Send it with put_loop_contacts. Each contact needs a name and a valid email. Company, role, a LinkedIn or website URL, a short note, why they are a fit, and source URLs are optional. Do not include a postal address. A person accepts or rejects each contact. The next step receives only the accepted contacts.",
    taskExpectation: "Expected output: contacts. Send them with put_task_contacts. Each person needs a name and a valid email. Company, role, a LinkedIn or website URL, a short note, why they are a fit, and source URLs are optional. Do not include a postal address.",
    loopTool: "put_loop_contacts",
    taskTool: "put_task_contacts",
    review: "contacts",
    export: "csv",
  },
] as const

export type ResponseTypeId = (typeof RESPONSE_TYPES)[number]["id"]

export function responseType(id: ResponseTypeId) {
  const found = RESPONSE_TYPES.find((type) => type.id === id)
  if (!found) throw new Error(`Unknown response type ${id}`)
  return found
}

export function isResponseType(value: unknown): value is ResponseTypeId {
  return RESPONSE_TYPES.some((type) => type.id === value)
}
