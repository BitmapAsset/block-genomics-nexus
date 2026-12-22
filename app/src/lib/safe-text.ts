/**
 * Text for a log line from any thrown value, without ever throwing.
 *
 * Error logging runs inside catch blocks and inside the rate limiter's
 * "never throws" path, so it must survive values that break plain coercion:
 * an object with no prototype (`String(x)` throws), a `toString` that throws,
 * an Error whose `message` is not a string, a Proxy whose getters throw. Each
 * falls back to a fixed tag. The result is capped at `max` characters, because
 * some messages repeat request input (a Prisma validation error renders the
 * call's arguments after "Invalid `prisma.x.y()` invocation").
 */
export function safeErrorText(value: unknown, max: number, opts: { stack?: boolean } = {}): string {
  let text: string;
  try {
    text = describe(value, opts.stack === true);
  } catch {
    text = fallbackTag(value);
  }
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…[+${text.length - max} chars]`;
}

function describe(value: unknown, withStack: boolean): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (value instanceof Error) {
    if (withStack && typeof value.stack === 'string') return value.stack;
    const name = typeof value.name === 'string' ? value.name : 'Error';
    return typeof value.message === 'string' ? `${name}: ${value.message}` : `${name}: [non-string message]`;
  }
  const s = String(value);
  return typeof s === 'string' ? s : fallbackTag(value);
}

function fallbackTag(value: unknown): string {
  try {
    return `[unprintable ${Object.prototype.toString.call(value)}]`;
  } catch {
    return '[unprintable value]';
  }
}
