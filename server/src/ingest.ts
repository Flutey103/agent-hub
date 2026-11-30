import { extractText } from "unpdf";
import mammoth from "mammoth";
import { KNOWLEDGE_FILE_LIMIT, KNOWLEDGE_MARKDOWN_LIMIT } from "../../shared/knowledge.js";
import { HubError } from "./db.js";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function assertKnowledgeUpload(bytes: Uint8Array, mime: string): void {
  if (bytes.byteLength < 1) throw new HubError("The file is empty.", 400);
  if (bytes.byteLength > KNOWLEDGE_FILE_LIMIT) throw new HubError("Files must be 3 MB or smaller.", 400);
  if (!["text/plain", "text/markdown", "application/pdf", DOCX].includes(mime)) {
    throw new HubError("Upload a PDF, a Word document, or Markdown.", 400);
  }
}

/** Pull Markdown or plain text out of an upload. PDF uses unpdf. Word uses mammoth. Both run on the Worker. */
export async function extractMarkdown(bytes: Uint8Array, mime: string): Promise<string> {
  assertKnowledgeUpload(bytes, mime);
  let text = "";
  if (mime === "text/plain" || mime === "text/markdown") text = new TextDecoder().decode(bytes);
  else if (mime === "application/pdf") {
    const extracted = await extractText(bytes, { mergePages: true });
    text = extracted.text;
  } else {
    const extracted = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    text = extracted.value;
  }
  const markdown = text.replace(/\u0000/g, "").trim();
  if (!markdown) throw new HubError("No text could be read from that file.", 400);
  if (markdown.length > KNOWLEDGE_MARKDOWN_LIMIT) throw new HubError("The extracted text is longer than 200,000 characters.", 400);
  return markdown;
}
