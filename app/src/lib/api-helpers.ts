import { NextResponse } from 'next/server';
import { verifyBip322 } from '@/lib/bip322';
import { safeErrorText } from '@/lib/safe-text';

interface SuccessResponse<T> {
  success: true;
  data: T;
}

interface ErrorResponse {
  success: false;
  error: string;
  /** Present on every 5xx: quote it to support; the server log carries the same id. */
  requestId?: string;
}

/** The only text a 5xx body carries unless the caller opted in with `expose`. */
export const GENERIC_SERVER_ERROR = 'Something went wrong on our side. Please try again.';

export interface ErrorOptions {
  /**
   * The message was written for the caller and is safe to show on a 5xx, e.g. a
   * 503 "On-chain ownership could not be confirmed right now. Retry shortly.".
   * Set it only for a string literal or a lib result whose 5xx reasons are all
   * literals. Never for a caught exception's text: that is what this guards.
   */
  expose?: boolean;
  /** The caught value behind the error. Logged with the request id, never sent. */
  cause?: unknown;
}

/** A fresh id for one failed request. */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Cap for the logged message and cause. A Prisma validation error renders the
 * call's arguments, request input included, after "Invalid `prisma.x.y()`
 * invocation" (@prisma/client 6.19.3 runtime/library.js), so the cap applies to
 * every cause, whatever it is.
 */
export const LOGGED_CAUSE_MAX = 2_000;

/** Never throws: it runs inside a route's catch block. */
function describeCause(cause: unknown): string | undefined {
  if (cause === undefined) return undefined;
  return safeErrorText(cause, LOGGED_CAUSE_MAX, { stack: true });
}

/**
 * Wrap a successful API response in the standard `{ success: true, data }` envelope.
 * @param data - Response payload
 * @param status - HTTP status code (default 200)
 * @param headers - Extra response headers (e.g. sandbox `X-RateLimit-*`)
 */
export function success<T>(
  data: T,
  status = 200,
  headers?: Record<string, string>
): NextResponse<SuccessResponse<T>> {
  return NextResponse.json({ success: true as const, data }, { status, headers });
}

/**
 * Wrap an error API response in the standard `{ success: false, error }` envelope.
 *
 * Below 500 the message is sent as given: those are written for the caller.
 * From 500 up, in every environment, the body says GENERIC_SERVER_ERROR and
 * carries a `requestId` (also sent as `X-Request-Id`); the real message goes to
 * the server log under the same id. Routes pass `message` straight from a catch
 * block, so this is the one place that keeps an exception's text (a database
 * host, a column name, an upstream URL) out of a response. A deliberate,
 * caller-facing 5xx text keeps its words with `{ expose: true }`.
 *
 * @param message - Error description (logged, not sent, on a 5xx without `expose`)
 * @param status - HTTP status code (default 400)
 */
export function error(message: string, status = 400, opts: ErrorOptions = {}): NextResponse<ErrorResponse> {
  if (status < 500) {
    return NextResponse.json({ success: false as const, error: message }, { status });
  }
  const requestId = newRequestId();
  // The log is best effort: error() runs inside a route's catch block and must not throw.
  try {
    const entry = JSON.stringify({
      event: 'api_error',
      requestId,
      status,
      exposed: opts.expose === true,
      message: safeErrorText(message, LOGGED_CAUSE_MAX),
      cause: describeCause(opts.cause),
    });
    if (opts.expose) console.warn('[api-error]', entry);
    else console.error('[api-error]', entry);
  } catch {
    /* a log line is not worth a second failure */
  }
  return NextResponse.json(
    { success: false as const, error: opts.expose ? message : GENERIC_SERVER_ERROR, requestId },
    { status, headers: { 'X-Request-Id': requestId } }
  );
}

/** After `<`, these start a tag, end tag, comment/doctype or processing instruction. */
const TAG_OPENER = /[A-Za-z!/?]/;

/**
 * Sanitize user input: trim whitespace, truncate to maxLength, strip HTML tags.
 *
 * Every `<…>` span is removed, and so is every `<` left over that could still
 * open a tag (followed by a letter, `/`, `!`, `?`, or nothing). The single
 * `.replace(/<[^>]*>/g, '')` this replaces kept `<img src=x onerror=…` whenever
 * no `>` followed it, and that turns into a live tag the moment a consumer
 * appends markup (CodeQL js/incomplete-multi-character-sanitization). A `<`
 * that HTML reads as text (`a < b`, `<3`) is kept. One linear pass.
 *
 * @param str - Raw user input
 * @param maxLength - Maximum allowed length (default 500)
 */
export function sanitizeString(str: string, maxLength = 500): string {
  const s = str.trim().slice(0, maxLength);
  let out = '';
  let closeAhead = true;
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '<') {
      out += s[i++];
      continue;
    }
    if (closeAhead) {
      const close = s.indexOf('>', i + 1);
      if (close !== -1) {
        i = close + 1; // a whole tag
        continue;
      }
      closeAhead = false; // no '>' anywhere after here
    }
    // A '<' that nothing can close. Take its whole run at once, so dropping one
    // '<' cannot leave another touching the letter that follows.
    let j = i;
    while (j < s.length && s[j] === '<') j++;
    if (j < s.length && !TAG_OPENER.test(s[j])) out += s.slice(i, j);
    i = j;
  }
  return out;
}

/**
 * Validate a Bitcoin address format. Accepts bc1 (bech32/bech32m), 1 (P2PKH), and 3 (P2SH).
 * Does NOT verify checksum — pattern check only.
 */
export function isValidBitcoinAddress(address: string): boolean {
  // Basic validation — accepts bc1, 1, 3 prefixed addresses
  return /^(bc1[a-zA-HJ-NP-Z0-9]{25,90}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(address);
}

/**
 * Verify a BIP-322 wallet signature.
 *
 * Delegates to `lib/bip322.ts`, which accepts the base64 / base64url / hex
 * encodings different ordinals wallets emit and fails closed on everything else.
 */
export function verifyWalletSignature(address: string, message: string, signature: string): boolean {
  return verifyBip322(address, message, signature);
}
