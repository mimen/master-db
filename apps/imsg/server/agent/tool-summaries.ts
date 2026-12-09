/** How Comma's own tools read in the transcript, by full tool name. A null hides the step. */
export const APP_TOOL_SUMMARIES: Record<string, ((input: Record<string, unknown>) => string) | null> = {
  mcp__comma__read_thread: () => "Read the thread",
  mcp__comma__search_thread: (input) => `Searched: ${String(input.query ?? "")}`,
  mcp__comma__get_people: () => "Looked up people",
  mcp__comma__read_person: (input) => input.handle ? `Read other conversations with ${String(input.handle)}` : "Read their other conversations",
  mcp__comma__get_attachment: () => "Opened an attachment",
  mcp__comma__send_message: () => "Asked to send a message",
  mcp__comma__set_draft: () => "Drafted a reply",
  mcp__comma__attach_file: () => "Attached a file",
};
