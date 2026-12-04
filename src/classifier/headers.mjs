/**
 * RFC 2369 & RFC 8058 List-Unsubscribe header parser.
 * Strictly validates https: and mailto: schemes; rejects javascript:, data:, http: (unless explicitly allowed), and malformed URIs.
 */

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/;
const ONE_CLICK_RE = /\blist-unsubscribe\s*=\s*one-click\b/i;
const BULK_PRECEDENCE_RE = /^(bulk|list|junk)$/i;

/**
 * Unfolds RFC 5322 folded header whitespace and trims.
 * @param {unknown} raw
 * @returns {string}
 */
function unfoldHeaderValue(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => unfoldHeaderValue(item)).filter(Boolean).join(", ");
  }
  if (raw === null || raw === undefined) return "";
  return String(raw).replace(/\r?\n[ \t]+/g, " ").trim();
}

/**
 * Case-insensitive header lookup supporting plain objects, Maps, and Gmail-style [{ name, value }] arrays.
 * @param {Record<string, unknown> | Map<string, unknown> | Array<{name?: string, value?: string}> | null | undefined} headers
 * @param {string} targetName
 * @returns {string}
 */
export function getHeaderCaseInsensitive(headers, targetName) {
  if (!headers) return "";
  const needle = targetName.toLowerCase();

  if (Array.isArray(headers)) {
    const matches = [];
    for (const entry of headers) {
      if (entry && typeof entry.name === "string" && entry.name.toLowerCase() === needle) {
        const val = unfoldHeaderValue(entry.value);
        if (val) matches.push(val);
      }
    }
    return matches.join(", ");
  }

  if (headers instanceof Map) {
    const matches = [];
    for (const [k, v] of headers.entries()) {
      if (typeof k === "string" && k.toLowerCase() === needle) {
        const val = unfoldHeaderValue(v);
        if (val) matches.push(val);
      }
    }
    return matches.join(", ");
  }

  if (typeof headers === "object") {
    const matches = [];
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === needle) {
        const val = unfoldHeaderValue(v);
        if (val) matches.push(val);
      }
    }
    return matches.join(", ");
  }

  return "";
}

/**
 * Validates a single candidate URI extracted from List-Unsubscribe.
 * @param {string} rawCandidate
 * @param {{ allowUnsafeHttp?: boolean }} options
 */
function classifyCandidateUri(rawCandidate, options) {
  const candidate = rawCandidate.trim();
  if (!candidate || CONTROL_OR_SPACE_RE.test(candidate)) {
    return { valid: false, reason: "malformed_or_whitespace", url: candidate };
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { valid: false, reason: "malformed_url", url: candidate };
  }

  const protocol = parsed.protocol.toLowerCase();

  if (protocol === "https:") {
    if (!parsed.hostname || CONTROL_OR_SPACE_RE.test(parsed.hostname)) {
      return { valid: false, reason: "missing_hostname", url: candidate };
    }
    return { valid: true, kind: "https", url: candidate };
  }

  if (protocol === "http:") {
    if (options.allowUnsafeHttp === true && parsed.hostname) {
      return { valid: true, kind: "http_unsafe", url: candidate };
    }
    return { valid: false, unsafe: true, reason: "insecure_http", url: candidate };
  }

  if (protocol === "mailto:") {
    let recipient = "";
    try {
      recipient = decodeURIComponent(parsed.pathname || "").trim();
    } catch {
      return { valid: false, reason: "malformed_mailto", url: candidate };
    }
    if (!recipient) {
      return { valid: false, reason: "empty_mailto_recipient", url: candidate };
    }
    const recipients = recipient.split(",").map((addr) => addr.trim()).filter(Boolean);
    if (recipients.length === 0 || !recipients.every((addr) => EMAIL_RE.test(addr))) {
      return { valid: false, reason: "invalid_mailto_recipient", url: candidate };
    }
    return { valid: true, kind: "mailto", url: candidate };
  }

  return {
    valid: false,
    unsafe: true,
    reason: `disallowed_scheme:${protocol}`,
    url: candidate,
  };
}

/**
 * Parses RFC 2369 List-Unsubscribe and RFC 8058 List-Unsubscribe-Post headers.
 *
 * @param {Record<string, unknown> | Map<string, unknown> | Array<{name?: string, value?: string}> | null | undefined} headers
 * @param {{ allowUnsafeHttp?: boolean }} [options]
 * @returns {{
 *   httpsUrls: string[],
 *   mailtoUrls: string[],
 *   hasOneClickPost: boolean,
 *   method: "rfc8058" | "web_form" | "mailto" | "none",
 *   preferredHttpsUrl: string | null,
 *   preferredMailtoUrl: string | null,
 *   isBulk: boolean,
 *   unsafeUrls: Array<{ url: string, reason: string }>,
 *   rejectedUrls: Array<{ url: string, reason: string }>,
 *   httpUnsafeUrls?: string[]
 * }}
 */
export function parseListUnsubscribeHeaders(headers, options = {}) {
  const listUnsub = getHeaderCaseInsensitive(headers, "List-Unsubscribe");
  const listUnsubPost = getHeaderCaseInsensitive(headers, "List-Unsubscribe-Post");
  const precedence = getHeaderCaseInsensitive(headers, "Precedence");
  const autoSubmitted = getHeaderCaseInsensitive(headers, "Auto-Submitted");
  const listId = getHeaderCaseInsensitive(headers, "List-Id");

  const httpsUrls = [];
  const mailtoUrls = [];
  const httpUnsafeUrls = [];
  const unsafeUrls = [];
  const rejectedUrls = [];
  const seenHttps = new Set();
  const seenMailto = new Set();

  if (listUnsub) {
    const bracketMatches = [...listUnsub.matchAll(/<([^<>]*)>/g)];
    for (const match of bracketMatches) {
      const verdict = classifyCandidateUri(match[1], options);
      if (verdict.valid) {
        if (verdict.kind === "https" && !seenHttps.has(verdict.url)) {
          seenHttps.add(verdict.url);
          httpsUrls.push(verdict.url);
        } else if (verdict.kind === "http_unsafe") {
          httpUnsafeUrls.push(verdict.url);
          unsafeUrls.push({ url: verdict.url, reason: "insecure_http_allowed" });
        } else if (verdict.kind === "mailto" && !seenMailto.has(verdict.url)) {
          seenMailto.add(verdict.url);
          mailtoUrls.push(verdict.url);
        }
      } else {
        const entry = { url: verdict.url, reason: verdict.reason };
        rejectedUrls.push(entry);
        if (verdict.unsafe) unsafeUrls.push(entry);
      }
    }

    // Flag unbracketed non-empty tokens (outside RFC 2369 angle brackets) so unsafe schemes cannot slip past silently.
    const remainder = listUnsub.replace(/<[^<>]*>/g, " ").replace(/,/g, " ").trim();
    if (remainder) {
      for (const token of remainder.split(/\s+/)) {
        if (!token || token.startsWith("(") || token.endsWith(")")) continue;
        const entry = { url: token, reason: "unbracketed_or_malformed" };
        rejectedUrls.push(entry);
        if (/^(javascript|data|vbscript|http):/i.test(token)) {
          unsafeUrls.push(entry);
        }
      }
    }
  }

  const hasOneClickPost = Boolean(
    listUnsubPost && ONE_CLICK_RE.test(listUnsubPost) && httpsUrls.length > 0
  );

  let method = "none";
  if (hasOneClickPost) {
    method = "rfc8058";
  } else if (httpsUrls.length > 0) {
    method = "web_form";
  } else if (options.allowUnsafeHttp === true && httpUnsafeUrls.length > 0) {
    method = "web_form";
  } else if (mailtoUrls.length > 0) {
    method = "mailto";
  }

  const isAutoSubmitted = Boolean(autoSubmitted && !/^(no|false)$/i.test(autoSubmitted));
  const isBulk = Boolean(
    (precedence && BULK_PRECEDENCE_RE.test(precedence)) ||
      isAutoSubmitted ||
      listId.length > 0 ||
      httpsUrls.length > 0 ||
      mailtoUrls.length > 0
  );

  const result = {
    httpsUrls,
    mailtoUrls,
    hasOneClickPost,
    method,
    preferredHttpsUrl: httpsUrls[0] ?? null,
    preferredMailtoUrl: mailtoUrls[0] ?? null,
    isBulk,
    unsafeUrls,
    rejectedUrls,
  };

  if (options.allowUnsafeHttp === true && httpUnsafeUrls.length > 0) {
    result.httpUnsafeUrls = httpUnsafeUrls;
  }

  return result;
}
