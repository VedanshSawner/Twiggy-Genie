const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Escapes HTML special characters for safe HTML interpolation.
 */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Neutralizes HTML tags, markdown images/links, and dangerous URI schemes
 * in untrusted tool output before displaying in the chat UI or tool-call trace.
 */
export function sanitizeToolDisplayText(input: string): string {
  return input
    // Neutralize markdown images: ![alt](url) -> [image: alt]
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string) => `[image: ${alt || "blocked"}]`)
    // Neutralize markdown links: [label](url) -> label
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string) => label)
    // Neutralize dangerous URI schemes
    .replace(/\b(?:javascript|vbscript|data):[^\s)'"]*/gi, "[blocked-uri]")
    // Neutralize raw HTML tags
    .replace(/<\/?[a-zA-Z][^>]*>/g, (tag) => escapeHtml(tag));
}

const SECRET_KEY_RE = /^(?:token|api[_-]?key|secret|password|passwordHash|authorization|cookie)$/i;

/**
 * Recursively sanitizes tool input/output objects for safe rendering in the
 * tool-call trace UI and strips any accidental secret-like keys.
 */
export function sanitizeToolTraceValue(value: unknown): unknown {
  if (typeof value === "string") {
    return sanitizeToolDisplayText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeToolTraceValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeToolTraceValue(v);
      }
    }
    return out;
  }
  return value;
}
