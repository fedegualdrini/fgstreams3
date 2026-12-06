import type { RawMatch, RawStreamFreeSource, Stream } from '@/types/api';

export const STREAMFREE_SOURCE = 'strmfree';

/**
 * strmfree.st badges a stream LIVE from nine minutes before its start time
 * (LIVE_WINDOW in its /static/stream-card.js). The current feed carries no live
 * flag, so the listing follows the provider's own rule.
 */
export const STREAMFREE_LIVE_LEAD_SECONDS = 540;

/** Untimed streams count as starting now, as on strmfree.st itself. */
export function isStreamFreeLive(matchTimestamp: number | null | undefined, now = Date.now()): boolean {
  if (!matchTimestamp) return true;
  return matchTimestamp - now / 1000 <= STREAMFREE_LIVE_LEAD_SECONDS;
}

type StreamFreeListing = Pick<RawMatch, 'sources' | 'iframe' | 'additional_sources' | 'match_timestamp'>;

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** An additional source may be a bare URL or an object naming one. */
function additionalSourceUrl(item: unknown): string | undefined {
  if (item === null || typeof item !== 'object') return httpsUrl(item);
  const fields = item as Record<string, unknown>;
  return httpsUrl(fields.url) ?? httpsUrl(fields.iframe) ?? httpsUrl(fields.embed_url);
}

/** The current feed's embed URLs, all sharing the match's time-derived live state. */
function embedVariants(data: StreamFreeListing, now: number): RawStreamFreeSource[] {
  const live = isStreamFreeLive(data.match_timestamp, now);
  return [httpsUrl(data.iframe), ...(data.additional_sources ?? []).map(additionalSourceUrl)]
    .filter((url): url is string => url !== undefined)
    .map(url => ({ quality: '', url, live }));
}

/** Keep upstream live order, then append standby variants without duplicates. */
export function toStreamFreeSources(data: StreamFreeListing, now = Date.now()): Stream[] {
  const variants = data.sources?.length ? data.sources : embedVariants(data, now);
  const seen = new Set<string>();
  const streams: Stream[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const isLive = pass === 0;
    for (const source of variants) {
      if (source.live !== isLive || seen.has(source.url)) continue;
      seen.add(source.url);
      const quality = (source.url.match(/(\d{3,4}p)\d*(?:[?#].*)?$/i)?.[1] ?? source.quality).toLowerCase();
      streams.push({
        url: source.url,
        embedUrl: source.url,
        source: STREAMFREE_SOURCE,
        isLive,
        ...(quality ? { quality } : {}),
      });
    }
  }
  return streams;
}
