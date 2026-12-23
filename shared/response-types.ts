/** Every response type a loop step or a standalone task can ask for. */

/** How an agent should send image-select bytes. Loop steps and standalone tasks share this. */
export const IMAGE_SELECT_UPLOAD_GUIDANCE =
  "Send each image in pieces with append_image_chunk, and include the sha256 checksum on every piece. If you can run a script that calls the tool, use pieces of about 48 to 96 KB. If you are writing the tool call yourself, use pieces of about 400 to 1,000 bytes. If an image would need more pieces than the limit allows at the chosen piece size, use larger pieces. If a piece is rejected for a checksum mismatch, halve the size and resend that same index. Before you decide uploads are impossible, send one piece of a few hundred bytes as a test. Never upload directly to a storage URL, and don't ask for signed upload URLs. Earlier notes saying uploads or pieces fail are out of date. When every image shows as ready, call complete_task, which sends the images to a person for review. Only call release_task after a small test piece has failed."

/** 15 MB fits in 65,536 pieces of 240 bytes, so a few-hundred-byte piece can still carry a full image. */
export const IMAGE_CHUNK_MAX_COUNT = 65536
export const IMAGE_CHUNK_MAX_INDEX = IMAGE_CHUNK_MAX_COUNT - 1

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
  {
    id: "emails",
    label: "Email drafts",
    blurb: "Suggested emails. A person approves, rejects, or edits each one. Nothing is sent until they approve, and Agent Hub does not send the mail.",
    loopExpectation: "Expected output: email drafts. Send them with put_loop_emails. Each draft needs to_name, to_email, subject, and body. cc, in_reply_to, and reason are optional. A person approves, rejects, or edits each draft before the loop continues. The next step receives only the approved text. Agent Hub does not send email. Send approved drafts later from your own Gmail or Outlook account with record_email_send.",
    taskExpectation: "Expected output: email drafts. Send them with put_task_emails. Each draft needs to_name, to_email, subject, and body. A person approves, rejects, or edits each one. Agent Hub does not send email.",
    loopTool: "put_loop_emails",
    taskTool: "put_task_emails",
    review: "emails",
    export: "none",
  },
  {
    id: "image_selects",
    label: "Image Selects",
    blurb: "A set of images with the text that goes with each one. A person checks the ones that should progress and can comment on an item.",
    loopExpectation: `Expected output: image selects. Send them with put_loop_image_selects. The reply is an upload_id. Then finish_image_upload. A piece may be up to 384 KB. PNG, JPEG, WebP, or GIF, up to 15 MB, not resized. A public https URL can be passed as source_url. A person checks the images that should progress. Unchecked images are dropped. ${IMAGE_SELECT_UPLOAD_GUIDANCE}`,
    taskExpectation: `Expected output: image selects. Send them with put_task_image_selects. The reply is an upload_id. Then finish_image_upload. A piece may be up to 384 KB. PNG, JPEG, WebP, or GIF, up to 15 MB, not resized. A public https URL can be passed as source_url. A person checks the images that should progress. ${IMAGE_SELECT_UPLOAD_GUIDANCE}`,
    loopTool: "put_loop_image_selects",
    taskTool: "put_task_image_selects",
    review: "images",
    export: "none",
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
