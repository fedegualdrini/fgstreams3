import { decodeStreamFreeSlug, parseStreamFreeEmbedUrl, streamFreeManifestPath } from './streamfreeDirect';

const MAX_HTML_BYTES = 512 * 1024;
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_URL_LENGTH = 2048;
// Observed live windows contain up to 15 segments; bound header lookups as well as bytes.
const MAX_MEDIA_PROBES = 32;
// Query order follows the provider's player. `_n` is the pre-December 2026 nonce;
// `_ta`, `_s` and `_sa` replaced it. Only fields the provider published are sent.
const AUTH_FIELDS = ['_t', '_ta', '_e', '_s', '_sa', '_n'] as const;
const OPTIONAL_TOKEN_FIELDS = ['_ta', '_s', '_sa'] as const;
const PROVIDER_ORIGINS: Record<string, true> = { 'https://strmfree.st': true, 'https://streamfree.top': true };
// Segments are hosted on TikTok's CDNs (US `ttcdn-us.com`, since December 2026 also
// Singapore `*.tiktok.com`) and carry their own signed query, so they stay verbatim.
const MEDIA_HOST = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:ttcdn-us\.com|tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com)$/;
// Object storage paths only: `/obj/<bucket>/...` (US) or `/tos-<bucket>/...` (Singapore).
const MEDIA_PATH = /^\/(?:obj|tos-[a-z0-9-]+)(?:\/[A-Za-z0-9_.-]+)+$/;
const MEDIA_QUERY_VALUE = /^[A-Za-z0-9_.~%+\/=-]{0,512}$/;

type Signature = { _t: string; _e: number; _n?: string; _ta?: string; _s?: string; _sa?: string };
export type StreamFreeEmbedData = { key: string; quality: string; suffix: string; variant: string; signature: Signature };

export interface StreamFreeMediaHeaders {
  status: number;
  contentType: string | null;
  contentLength: string | null;
  location: string | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function signingFields(value: unknown, now: number): Signature {
  const invalid = () => new Error('Invalid or expired StreamFree signing metadata.');
  if (!record(value) || typeof value._t !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value._t) ||
      !Number.isSafeInteger(value._e) || (value._e as number) <= Math.floor(now / 1000)) {
    throw invalid();
  }
  const signature: Signature = { _t: value._t, _e: value._e as number };
  if (value._n !== undefined) {
    if (typeof value._n !== 'string' || !/^[a-f0-9]{16}$/.test(value._n)) throw invalid();
    signature._n = value._n;
  }
  for (const field of OPTIONAL_TOKEN_FIELDS) {
    const token = value[field];
    if (token === undefined || token === null || token === '') continue;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(token)) throw invalid();
    signature[field] = token;
  }
  // A signature needs its second factor: the legacy nonce or the current token pair.
  if (signature._n === undefined && signature._s === undefined) throw invalid();
  return signature;
}

function signatureEntries(signature: Signature): [string, string][] {
  return AUTH_FIELDS.flatMap(field => signature[field] === undefined ? [] : [[field, String(signature[field])]]);
}

function oneMatch(text: string, pattern: RegExp): RegExpExecArray {
  const match = pattern.exec(text);
  if (!match || pattern.exec(text)) throw new Error('Unsupported StreamFree embed constants.');
  return match;
}

/** Read only literal constants and JSON, never execute any provider JavaScript. */
export function parseStreamFreeEmbed(html: string, embedUrl: string, now = Date.now()): StreamFreeEmbedData {
  const embed = parseStreamFreeEmbedUrl(embedUrl);
  if (html.length > MAX_HTML_BYTES) throw new Error('StreamFree embed exceeds the size limit.');
  // Statements may omit semicolons (the December 2026 page does).
  const statementEnd = String.raw`[ \t]*(?:;|(?=\r?\n))`;
  const literal = (name: string, value: string) => new RegExp(String.raw`\bconst\s+${name}\s*=\s*(['"])${value}\1${statementEnd}`, 'g');
  const quality = oneMatch(html, literal('QUALITY', '(540p|720p|1080p|2160p)'))[2];
  const suffix = oneMatch(html, literal('SOURCE_SUFFIX', '([1-9][0-9]?)?'))[2] ?? '';
  // The key is either inlined into VARIANT or declared once as STREAM_KEY.
  const variantKey = oneMatch(html, new RegExp(String.raw`\bconst\s+VARIANT\s*=\s*(?:(['"])([^'"\r\n]+)\1|(STREAM_KEY))\s*\+\s*QUALITY\s*\+\s*SOURCE_SUFFIX${statementEnd}`, 'g'));
  const key = decodeStreamFreeSlug(variantKey[3] ? oneMatch(html, literal('STREAM_KEY', '([^\'"\r\n]+)'))[2] : variantKey[2]);
  const variant = key + quality + suffix;
  const requested = decodeStreamFreeSlug(embed.pathname.replace(/\/$/, '').split('/').pop()!);
  // Bare API embeds select the provider's default source, not an arbitrary alternate.
  if (requested !== variant && !(requested === key && suffix === '')) {
    throw new Error('StreamFree embed constants do not match the requested stream.');
  }
  const start = oneMatch(html, /\bconst\s+_0x\s*=\s*(?=\{)/g);
  const offset = start.index + start[0].length;
  // JSON can contain nested objects and quoted braces. Bound the scan before parsing.
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let end = -1;
  for (let index = offset; index < Math.min(html.length, offset + MAX_METADATA_BYTES); index++) {
    const char = html[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      end = index + 1;
      break;
    }
  }
  if (end === -1 || !/^[ \t]*(?:;|\r?\n)/.test(html.slice(end, end + 32))) {
    throw new Error('Unsupported StreamFree signing metadata.');
  }
  const signatures: unknown = JSON.parse(html.slice(offset, end));
  // Older pages keyed signatures by quality; current ones key them by full variant.
  const signed = record(signatures) && (Object.hasOwn(signatures, variant) ? variant : Object.hasOwn(signatures, quality) ? quality : null);
  if (!signed) throw new Error('Missing StreamFree quality signature.');
  return { key, quality, suffix, variant, signature: signingFields((signatures as Record<string, unknown>)[signed], now) };
}

/** Metadata selects a known route, never a new host or a provider-supplied URL. */
export function streamFreeRootManifest(embedUrl: string, data: StreamFreeEmbedData, metadata: unknown): string {
  const embed = parseStreamFreeEmbedUrl(embedUrl);
  if (!record(metadata) || metadata.stream_key !== data.key || metadata.is_external !== false) {
    throw new Error('Unsupported StreamFree external or mismatched stream.');
  }
  const server = metadata.server_name ?? 'origin';
  if (typeof server !== 'string' || !/^[a-z0-9-]{1,64}$/.test(server)) {
    throw new Error('Unsupported StreamFree server metadata.');
  }
  const route = server === 'externalcdn' ? 'live-externalcdn' : server === 'origin' ? 'live' : 'live-cdn';
  const root = new URL(`/${route}/${data.variant}/index.m3u8`, embed);
  for (const [field, value] of signatureEntries(data.signature)) root.searchParams.set(field, value);
  return root.href;
}

/** Only stream-relative playlist names may cross the public manifest route boundary. */
export function validateStreamFreeVariant(variant: string | null): string | null {
  if (variant === null) return null;
  if (variant.length > MAX_URL_LENGTH || /[\x00-\x20\x7f\\#]/.test(variant) || !/^[A-Za-z0-9_-][A-Za-z0-9_./-]*\.m3u8(?:\?[^#\s\\]*)?$/.test(variant)) {
    throw new Error('Unsupported StreamFree variant.');
  }
  const [path] = variant.split('?');
  if (path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Unsupported StreamFree variant.');
  }
  const url = new URL(variant, 'https://variant.invalid/');
  for (const [key, value] of url.searchParams) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || value.length > 512 || /[\x00-\x20\x7f]/.test(value)) {
      throw new Error('Unsupported StreamFree variant query.');
    }
  }
  for (const field of AUTH_FIELDS) url.searchParams.delete(field);
  return url.pathname.slice(1) + url.search;
}

function parseRoot(rootUrl: string): URL {
  const root = new URL(rootUrl);
  if (!PROVIDER_ORIGINS[root.origin] || root.username || root.password || root.hash ||
      !/^\/(?:live|live-cdn|live-externalcdn)\/[^/]+\/index\.m3u8$/.test(root.pathname)) {
    throw new Error('Unsupported StreamFree manifest origin.');
  }
  decodeStreamFreeSlug(root.pathname.split('/')[2]);
  return root;
}

/** Reapply a newly resolved signature, rather than retaining expired nested tokens. */
export function resolveStreamFreeVariant(rootUrl: string, variant: string | null): string {
  const root = parseRoot(rootUrl);
  const relative = validateStreamFreeVariant(variant);
  const target = relative === null ? new URL(root) : new URL(relative, root);
  for (const field of AUTH_FIELDS) {
    const value = root.searchParams.get(field);
    if (value !== null) target.searchParams.set(field, value);
  }
  return target.href;
}

function safeResource(input: string, base: URL): URL {
  if (input.length > MAX_URL_LENGTH || /[\x00-\x20\x7f\\]/.test(input)) {
    throw new Error('Unsupported StreamFree resource URL.');
  }
  const url = new URL(input, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Unsupported StreamFree resource URL.');
  }
  return url;
}

/** A provider-signed TikTok CDN object, left browser-direct with its own query intact. */
function isTikTokMedia(url: URL): boolean {
  if (!MEDIA_HOST.test(url.hostname) || !MEDIA_PATH.test(url.pathname) ||
      url.pathname.split('/').some(part => part === '.' || part === '..')) {
    return false;
  }
  for (const [key, value] of url.searchParams) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || !MEDIA_QUERY_VALUE.test(value)) return false;
  }
  return true;
}

/** Relay playlists and inspect headers only; media bodies remain browser-direct. */
export async function rewriteStreamFreeManifest(
  text: string, baseUrl: string, rootUrl: string, embedUrl: string,
  probePublicMedia?: (url: string) => Promise<StreamFreeMediaHeaders>,
): Promise<string> {
  if (text.length > MAX_MANIFEST_BYTES || !/^#EXTM3U(?:\r?\n|$)/.test(text)) {
    throw new Error('The provider did not return a supported HLS manifest.');
  }
  const root = parseRoot(rootUrl);
  const directory = new URL('.', root).pathname;
  const mediaDirectory = `/live/${root.pathname.split('/')[2]}/`;
  const base = safeResource(baseUrl, root);
  if (base.hash || base.origin !== root.origin || !base.pathname.startsWith(directory)) {
    throw new Error('StreamFree playlist is outside the resolved stream.');
  }
  const checkedMedia = new Set<string>();
  const resolve = async (input: string): Promise<string> => {
    const url = safeResource(input, base);
    if (url.pathname.endsWith('.m3u8')) {
      if (url.hash || url.origin !== root.origin || !url.pathname.startsWith(directory) || /%/.test(url.pathname.slice(directory.length))) {
        throw new Error('StreamFree playlist is outside the resolved stream.');
      }
      const relative = validateStreamFreeVariant(url.pathname.slice(directory.length) + url.search)!;
      return streamFreeManifestPath(embedUrl, relative);
    }
    // Media fragments are browser-only metadata, never part of an HTTP resource.
    url.hash = '';
    if (isTikTokMedia(url)) return url.href;
    // The provider's /live-externalcdn playlist publishes these same media paths.
    // CDN1 requires provider headers; the matching public-site path does not.
    if ((url.origin !== 'https://cdn1.strmfree.st' && url.origin !== root.origin) ||
        !url.pathname.startsWith(mediaDirectory) || url.search ||
        !/^\d+\.js$/.test(url.pathname.slice(mediaDirectory.length)) || !probePublicMedia) {
      throw new Error('Unsupported StreamFree direct media URL.');
    }
    const publicUrl = new URL(url.pathname, root.origin).href;
    if (!checkedMedia.has(publicUrl)) {
      if (checkedMedia.size >= MAX_MEDIA_PROBES) throw new Error('Too many StreamFree media header lookups.');
      const result = await probePublicMedia(publicUrl);
      const type = result.contentType?.split(';')[0].trim().toLowerCase();
      const length = Number(result.contentLength);
      if (result.status !== 200 || result.location || !Number.isSafeInteger(length) || length <= 0 ||
          (type !== 'application/javascript' && type !== 'video/mp2t')) {
        throw new Error('StreamFree media has no verified public destination.');
      }
      checkedMedia.add(publicUrl);
    }
    return publicUrl;
  };
  const rewritten: string[] = [];
  // Header lookups stay sequential and share the request's total deadline.
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      rewritten.push(line);
      continue;
    }
    if (!trimmed.startsWith('#')) {
      rewritten.push(await resolve(trimmed));
      continue;
    }
    // Steering and variable substitution introduce fetch targets outside this vetted protocol.
    if (/^#EXT-X-(?:CONTENT-STEERING|DEFINE):/.test(trimmed)) {
      throw new Error('Unsupported StreamFree HLS extension.');
    }
    const colon = line.indexOf(':');
    if (colon === -1) {
      rewritten.push(line);
      continue;
    }
    const attributes = line.slice(colon + 1);
    let result = '';
    let offset = 0;
    // Parse whole quoted values so commas or URI-like text inside NAME cannot bypass validation.
    const pattern = /(?:^|,)\s*([A-Za-z0-9-]+)\s*=\s*("[^"\r\n]*"|[^,]*)/g;
    for (const match of attributes.matchAll(pattern)) {
      const name = match[1];
      if (name.toUpperCase() === 'X-ASSET-LIST') throw new Error('Unsupported StreamFree interstitial resource.');
      if (!/(?:URI|URL)$/i.test(name)) continue;
      if (name !== 'URI' || !/^"[^"\r\n]+"$/.test(match[2])) {
        throw new Error('Unsupported StreamFree HLS resource attribute.');
      }
      const valueStart = colon + 1 + match.index! + match[0].length - match[2].length;
      result += line.slice(offset, valueStart) + `"${await resolve(match[2].slice(1, -1))}"`;
      offset = valueStart + match[2].length;
    }
    rewritten.push(result + line.slice(offset));
  }
  return rewritten.join('\n');
}

async function readBounded(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  if (!response.body) throw new Error('Empty StreamFree response.');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel();
    throw new Error('StreamFree response exceeds the size limit.');
  }
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let bytes = 0;
  let text = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('StreamFree response exceeds the size limit.');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One bounded resolution per request; neither signed playlists nor metadata are cached. */
export async function loadStreamFreeManifest(embedUrl: string, variant: string | null, signal: AbortSignal): Promise<string> {
  const embed = parseStreamFreeEmbedUrl(embedUrl);
  validateStreamFreeVariant(variant);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  const fetchText = async (url: string, maxBytes: number, referer?: string): Promise<string> => {
    deadline.throwIfAborted();
    const response = await fetch(url, {
      method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit', signal: deadline,
      headers: referer ? { Referer: referer } : undefined,
    });
    if (!response.ok || response.redirected || (response.url && response.url !== url)) {
      await response.body?.cancel();
      throw new Error('StreamFree upstream request failed.');
    }
    return readBounded(response, maxBytes, deadline);
  };
  const data = parseStreamFreeEmbed(await fetchText(embed.href, MAX_HTML_BYTES), embed.href);
  const metadata: unknown = JSON.parse(await fetchText(new URL(`/get-stream-key/${data.key}`, embed).href, MAX_METADATA_BYTES));
  const root = streamFreeRootManifest(embed.href, data, metadata);
  const target = resolveStreamFreeVariant(root, variant);
  return rewriteStreamFreeManifest(await fetchText(target, MAX_MANIFEST_BYTES, embed.href), target, root, embed.href, async mediaUrl => {
    deadline.throwIfAborted();
    const response = await fetch(mediaUrl, {
      method: 'HEAD', redirect: 'manual', cache: 'no-store', credentials: 'omit', signal: deadline,
    });
    try {
      if (response.redirected || (response.url && response.url !== mediaUrl)) {
        throw new Error('Unexpected StreamFree media redirect.');
      }
      return {
        status: response.status,
        contentType: response.headers.get('content-type'),
        contentLength: response.headers.get('content-length'),
        location: response.headers.get('location'),
      };
    } finally {
      await response.body?.cancel();
    }
  });
}
