const CACHE_LIMIT = 40;
const objectUrlCache = new Map<string, string>();

export function getCachedObjectUrl(url: string): string | null {
  const hit = objectUrlCache.get(url) ?? null;
  if (hit) {
    objectUrlCache.delete(url);
    objectUrlCache.set(url, hit);
  }
  return hit;
}

export function cacheObjectUrl(url: string, objectUrl: string): void {
  const previous = objectUrlCache.get(url);
  if (previous && previous !== objectUrl) URL.revokeObjectURL(previous);
  objectUrlCache.set(url, objectUrl);
  while (objectUrlCache.size > CACHE_LIMIT) {
    const oldest = objectUrlCache.keys().next().value;
    if (oldest === undefined) break;
    const stale = objectUrlCache.get(oldest);
    objectUrlCache.delete(oldest);
    if (stale) URL.revokeObjectURL(stale);
  }
}

export function clearAttachmentObjectUrls(): void {
  for (const url of objectUrlCache.values()) URL.revokeObjectURL(url);
  objectUrlCache.clear();
}
