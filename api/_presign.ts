// Presigned GET URLs for R2 (S3 SigV4, query signing) — the same URLs aws4fetch signs, without its per-URL work: it
// imports the day's signing key into WebCrypto again for every URL and builds and sorts a URL object, which made
// signing a tileset's 3,486 files take ≈5 s of a first visit on a field PC (12-10 measurement: 1 s here for aws4fetch).
// Here the key is derived and imported once; each URL costs one SHA-256 and one HMAC. tests/presign.test.mjs checks
// that the URLs carry aws4fetch's signatures.

const enc = new TextEncoder();
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const hex = (buf: ArrayBuffer): string => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i++) s += HEX[b[i]]; return s; };
/** The characters RFC 3986 reserves that encodeURIComponent leaves alone, encoded too. */
const reserved = (s: string): string => s.replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const rfc3986 = (s: string): string => reserved(encodeURIComponent(s));

async function hmacRaw(key: ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

export type Presign = (url: string, expires: number) => Promise<string>;

/**
 * A signer for one moment (`now`): sign(url, expires) → the URL with SigV4 query parameters. `url`: https://host/path
 * (no query). `datetime` (YYYYMMDDTHHMMSSZ) fixes the moment for tests.
 */
export async function presigner({ accessKeyId, secretAccessKey, region = 'auto', service = 's3', datetime }: {
  accessKeyId: string; secretAccessKey: string; region?: string; service?: string; datetime?: string;
}): Promise<Presign> {
  const at = datetime ?? new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = at.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  let k = await hmacRaw(enc.encode(`AWS4${secretAccessKey}`).buffer as ArrayBuffer, day);
  k = await hmacRaw(k, region);
  k = await hmacRaw(k, service);
  k = await hmacRaw(k, 'aws4_request');
  const key = await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const credential = rfc3986(`${accessKeyId}/${scope}`);
  return async (url, expires) => {
    const m = /^https:\/\/([^/?#]+)(\/[^?#]*)$/.exec(url);
    if (!m) throw new Error('presign: https://host/path expected');
    const [, host, path] = m;
    let decoded: string;
    try { decoded = decodeURIComponent(path.replace(/\+/g, ' ')); } catch { decoded = path; }
    const canonicalPath = reserved(encodeURIComponent(decoded).replace(/%2F/g, '/'));
    // Parameter names in canonical (byte) order; values encoded as SigV4 asks.
    const query = `X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${credential}&X-Amz-Date=${at}&X-Amz-Expires=${expires}&X-Amz-SignedHeaders=host`;
    const canonical = `GET\n${canonicalPath}\n${query}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`;
    const toSign = `AWS4-HMAC-SHA256\n${at}\n${scope}\n${hex(await crypto.subtle.digest('SHA-256', enc.encode(canonical)))}`;
    return `${url}?${query}&X-Amz-Signature=${hex(await crypto.subtle.sign('HMAC', key, enc.encode(toSign)))}`;
  };
}
