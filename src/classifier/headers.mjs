/**
 * RFC 2369 & RFC 8058 List-Unsubscribe header parser.
 * Strictly validates https: and mailto: schemes; rejects javascript:, data:, http: (unless explicitly allowed), and malformed URIs.
 */

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/;
const ONE_CLICK_RE = /\blist-unsubscribe\s*=\s*one-click\b/i;
const BULK_PRECEDENCE_RE = /^(bulk|list|junk)$/i;

const FOLDED_WS_RE = /\r?\n[ \t]+/g;
const UNSAFE_UNBRACKETED_SCHEME_RE = /^(javascript|data|vbscript|http):/i;
const AUTO_SUBMITTED_NO_RE = /^(no|false)$/i;

/**
 * Unfolds RFC 5322 folded header whitespace and trims.
 * @param {unknown} raw
 * @returns {string}
 */
function unfoldHeaderValue(raw) {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "string") {
    if (raw.indexOf("\n") === -1) return raw.trim();
    return raw.replace(FOLDED_WS_RE, " ").trim();
  }
  if (Array.isArray(raw)) {
    let out = "";
    for (let i = 0; i < raw.length; i += 1) {
      const val = unfoldHeaderValue(raw[i]);
      if (val) out = out ? `${out}, ${val}` : val;
    }
    return out;
  }
  const s = String(raw);
  return s.indexOf("\n") === -1 ? s.trim() : s.replace(FOLDED_WS_RE, " ").trim();
}

function appendHeaderVal(current, rawVal) {
  const val = unfoldHeaderValue(rawVal);
  if (!val) return current;
  return current ? `${current}, ${val}` : val;
}

/**
 * Extracts the 5 relevant RFC 2369/8058 headers in a single pass over the header collection.
 */
function extractRelevantHeaders(headers) {
  let listUnsub = "";
  let listUnsubPost = "";
  let precedence = "";
  let autoSubmitted = "";
  let listId = "";

  if (!headers) {
    return { listUnsub, listUnsubPost, precedence, autoSubmitted, listId };
  }

  const record = (k, v) => {
    const len = k.length;
    if (len === 16 && (k === "List-Unsubscribe" || k.toLowerCase() === "list-unsubscribe")) {
      listUnsub = appendHeaderVal(listUnsub, v);
    } else if (len === 21 && (k === "List-Unsubscribe-Post" || k.toLowerCase() === "list-unsubscribe-post")) {
      listUnsubPost = appendHeaderVal(listUnsubPost, v);
    } else if (len === 10 && (k === "Precedence" || k.toLowerCase() === "precedence")) {
      precedence = appendHeaderVal(precedence, v);
    } else if (len === 14 && (k === "Auto-Submitted" || k.toLowerCase() === "auto-submitted")) {
      autoSubmitted = appendHeaderVal(autoSubmitted, v);
    } else if (len === 7 && (k === "List-Id" || k.toLowerCase() === "list-id")) {
      listId = appendHeaderVal(listId, v);
    }
  };

  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length; i += 1) {
      const entry = headers[i];
      if (entry && typeof entry.name === "string") {
        record(entry.name, entry.value);
      }
    }
  } else if (headers instanceof Map) {
    for (const [k, v] of headers.entries()) {
      if (typeof k === "string") record(k, v);
    }
  } else if (typeof headers === "object") {
    for (const k in headers) {
      if (Object.hasOwn(headers, k)) record(k, headers[k]);
    }
  }

  return { listUnsub, listUnsubPost, precedence, autoSubmitted, listId };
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

const URI_VERDICT_CACHE_STRICT = new Map();
const URI_VERDICT_CACHE_ALLOW_HTTP = new Map();
const MAX_URI_CACHE_SIZE = 4096;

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

  const allowUnsafeHttp = options.allowUnsafeHttp === true;
  const cache = allowUnsafeHttp ? URI_VERDICT_CACHE_ALLOW_HTTP : URI_VERDICT_CACHE_STRICT;
  const cached = cache.get(candidate);
  if (cached !== undefined) return cached;

  let verdict;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    verdict = { valid: false, reason: "malformed_url", url: candidate };
    if (cache.size < MAX_URI_CACHE_SIZE) cache.set(candidate, verdict);
    return verdict;
  }

  const protocol = parsed.protocol.toLowerCase();

  if (protocol === "https:") {
    if (!parsed.hostname || CONTROL_OR_SPACE_RE.test(parsed.hostname)) {
      verdict = { valid: false, reason: "missing_hostname", url: candidate };
    } else {
      verdict = { valid: true, kind: "https", url: candidate };
    }
  } else if (protocol === "http:") {
    if (allowUnsafeHttp && parsed.hostname) {
      verdict = { valid: true, kind: "http_unsafe", url: candidate };
    } else {
      verdict = { valid: false, unsafe: true, reason: "insecure_http", url: candidate };
    }
  } else if (protocol === "mailto:") {
    let recipient = "";
    try {
      recipient = decodeURIComponent(parsed.pathname || "").trim();
    } catch {
      verdict = { valid: false, reason: "malformed_mailto", url: candidate };
    }
    if (!verdict) {
      if (!recipient) {
        verdict = { valid: false, reason: "empty_mailto_recipient", url: candidate };
      } else {
        const recipients = recipient.split(",").map((addr) => addr.trim()).filter(Boolean);
        if (recipients.length === 0 || !recipients.every((addr) => EMAIL_RE.test(addr))) {
          verdict = { valid: false, reason: "invalid_mailto_recipient", url: candidate };
        } else {
          verdict = { valid: true, kind: "mailto", url: candidate };
        }
      }
    }
  } else {
    verdict = {
      valid: false,
      unsafe: true,
      reason: `disallowed_scheme:${protocol}`,
      url: candidate,
    };
  }

  if (cache.size >= MAX_URI_CACHE_SIZE) {
    cache.clear();
  }
  cache.set(candidate, verdict);
  return verdict;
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
  const { listUnsub, listUnsubPost, precedence, autoSubmitted, listId } =
    extractRelevantHeaders(headers);

  const httpsUrls = [];
  const mailtoUrls = [];
  const httpUnsafeUrls = [];
  const unsafeUrls = [];
  const rejectedUrls = [];

  if (listUnsub) {
    let seenHttps = null;
    let seenMailto = null;
    const len = listUnsub.length;
    let cursor = 0;
    let remainder = "";

    while (cursor < len) {
      const openIdx = listUnsub.indexOf("<", cursor);
      if (openIdx === -1) {
        if (cursor < len) remainder += ` ${listUnsub.slice(cursor)}`;
        break;
      }
      if (openIdx > cursor) {
        remainder += ` ${listUnsub.slice(cursor, openIdx)}`;
      }
      const closeIdx = listUnsub.indexOf(">", openIdx + 1);
      if (closeIdx === -1) {
        remainder += ` ${listUnsub.slice(openIdx)}`;
        break;
      }

      // Skip nested '<' inside an unclosed bracket by handling standard <...> tokens identically to /<([^<>]*)>/g
      const inner = listUnsub.slice(openIdx + 1, closeIdx);
      const nestedOpen = inner.lastIndexOf("<");
      if (nestedOpen !== -1) {
        remainder += ` ${listUnsub.slice(openIdx, openIdx + 1 + nestedOpen)}`;
        cursor = openIdx + 1 + nestedOpen;
        continue;
      }

      const verdict = classifyCandidateUri(inner, options);
      if (verdict.valid) {
        if (verdict.kind === "https") {
          if (httpsUrls.length === 0) {
            httpsUrls.push(verdict.url);
          } else {
            if (!seenHttps) seenHttps = new Set(httpsUrls);
            if (!seenHttps.has(verdict.url)) {
              seenHttps.add(verdict.url);
              httpsUrls.push(verdict.url);
            }
          }
        } else if (verdict.kind === "http_unsafe") {
          httpUnsafeUrls.push(verdict.url);
          unsafeUrls.push({ url: verdict.url, reason: "insecure_http_allowed" });
        } else if (verdict.kind === "mailto") {
          if (mailtoUrls.length === 0) {
            mailtoUrls.push(verdict.url);
          } else {
            if (!seenMailto) seenMailto = new Set(mailtoUrls);
            if (!seenMailto.has(verdict.url)) {
              seenMailto.add(verdict.url);
              mailtoUrls.push(verdict.url);
            }
          }
        }
      } else {
        const entry = { url: verdict.url, reason: verdict.reason };
        rejectedUrls.push(entry);
        if (verdict.unsafe) unsafeUrls.push(entry);
      }
      cursor = closeIdx + 1;
    }

    // Flag unbracketed non-empty tokens (outside RFC 2369 angle brackets) so unsafe schemes cannot slip past silently.
    const cleanedRemainder = remainder.replace(/,/g, " ").trim();
    if (cleanedRemainder) {
      for (const token of cleanedRemainder.split(/\s+/)) {
        if (!token || token.startsWith("(") || token.endsWith(")")) continue;
        const entry = { url: token, reason: "unbracketed_or_malformed" };
        rejectedUrls.push(entry);
        if (UNSAFE_UNBRACKETED_SCHEME_RE.test(token)) {
          unsafeUrls.push(entry);
        }
      }
    }
  }

  const hasOneClickPost = Boolean(
    listUnsubPost && httpsUrls.length > 0 && ONE_CLICK_RE.test(listUnsubPost)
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

  const isAutoSubmitted = Boolean(autoSubmitted && !AUTO_SUBMITTED_NO_RE.test(autoSubmitted));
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
