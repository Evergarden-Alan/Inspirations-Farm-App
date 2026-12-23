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
  // Do not revoke replaced/evicted URLs: mounted <img> elements may still use
  // them (same behavior as the pre-extraction cache).
  objectUrlCache.set(url, objectUrl);
  while (objectUrlCache.size > CACHE_LIMIT) {
    const oldest = objectUrlCache.keys().next().value;
    if (oldest === undefined) break;
    objectUrlCache.delete(oldest);
  }
}

export function clearAttachmentObjectUrls(): void {
  for (const url of objectUrlCache.values()) URL.revokeObjectURL(url);
  objectUrlCache.clear();
}
