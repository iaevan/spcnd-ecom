/** What Cloudflare takes in one query (Durable Objects, SQL storage limits). */
const MAX_PARAMS = 100;
const MAX_LIKE_BYTES = 50;

/** A quoted name or text, a `like ?` with its column, or a placeholder. */
const TOKEN = /'(?:[^']|'')*'|((?:"[^"]*"\.)?"[^"]*") like \?|"[^"]*"|\?/gi;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * SQLite on Cloudflare refuses two kinds of query that the shop makes: one with
 * more than 100 values (an order with nine lines has more) and a search for more
 * than 50 bytes (17 Bangla letters). Both are rewritten to mean the same.
 */
export function fitQuery(text: string, params: unknown[]): { text: string; params: unknown[] } {
  const tooMany = params.length > MAX_PARAMS;
  const tooLong = (value: unknown) => typeof value === 'string' && bytes(value) > MAX_LIKE_BYTES;
  if (!tooMany && !params.some(tooLong)) return { text, params };

  const fitted = [...params];
  let next = 0;
  // Over the limit, all values travel as one JSON list and each placeholder reads its own.
  const placeholder = () => {
    const index = next++;
    return tooMany ? `json_extract(?1, '$[${index}]')` : '?';
  };
  const rewritten = text.replace(TOKEN, (token, column?: string) => {
    if (token === '?') return placeholder();
    if (!column) return token;
    const pattern = params[next];
    const contains = typeof pattern === 'string' ? /^%(.*)%$/s.exec(pattern) : null;
    if (!tooLong(pattern) || !contains) return `${column} like ${placeholder()}`;
    fitted[next] = contains[1];
    // LIKE ignores case for a to z only, and so does lower().
    return `instr(lower(${column}), lower(${placeholder()})) > 0`;
  });
  return { text: rewritten, params: tooMany ? [JSON.stringify(fitted)] : fitted };
}
