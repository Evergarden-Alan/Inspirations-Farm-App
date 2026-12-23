"use client";

import { useEffect, useState } from "react";

import { apiFetch, AuthError } from "@/lib/api";
import { cacheObjectUrl, getCachedObjectUrl } from "@/lib/attachment-cache";

/**
 * Image renderer for attachments stored in the private GitHub repo.
 *
 * `![[file.png]]` embeds are rewritten (transformWikilinkImages) to
 * `![](/api/attachment?file=…)` — a relative URL that passes rehype-sanitize's
 * default schema. The browser sends the HttpOnly session cookie via apiFetch
 * and renders a locally-created blob: object URL. Object URLs are shared
 * through the module-level cache so repeated renders don't re-fetch.
 */

const ATTACHMENT_SRC_PREFIX = "/api/attachment";

async function loadObjectUrl(url: string): Promise<string> {
  const cached = getCachedObjectUrl(url);
  if (cached) return cached;

  const res = await apiFetch(url);
  if (!res.ok) throw new Error(`attachment ${res.status}`);
  const type = res.headers.get("content-type") ?? "image/png";
  const objectUrl = URL.createObjectURL(
    new Blob([await res.arrayBuffer()], { type })
  );

  cacheObjectUrl(url, objectUrl);
  return objectUrl;
}

interface ProxiedImageProps {
  src?: string | Blob;
  alt?: string;
}

export function ProxiedImage({ src, alt = "" }: ProxiedImageProps) {
  // react-markdown hands us its parsed src (string | Blob per React's img
  // types); anything that isn't the attachment route's string URL renders
  // natively below.
  const url = typeof src === "string" ? src : undefined;
  const initialObjectUrl = () =>
    url && url.startsWith(ATTACHMENT_SRC_PREFIX) ? getCachedObjectUrl(url) ?? null : null;
  const [loaded, setLoaded] = useState(() => ({
    url: url ?? "",
    objectUrl: initialObjectUrl(),
    failed: false,
  }));
  const current = loaded.url === url
    ? loaded
    : { url: url ?? "", objectUrl: initialObjectUrl(), failed: false };
  const objectUrl = current.objectUrl;
  const failed = current.failed;

  useEffect(() => {
    if (!url || !url.startsWith(ATTACHMENT_SRC_PREFIX)) return;

    let cancelled = false;
    loadObjectUrl(url).then(
      (nextUrl) => {
        if (!cancelled) setLoaded({ url, objectUrl: nextUrl, failed: false });
      },
      (err) => {
        // AuthError already triggered a full navigation to /login; anything
        // else is a missing/broken image — show the muted fallback row.
        if (!cancelled && !(err instanceof AuthError)) {
          setLoaded({ url, objectUrl: null, failed: true });
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [url]);

  // Non-attachment images (regular http(s) markdown images) render natively.
  if (!url || !url.startsWith(ATTACHMENT_SRC_PREFIX)) {
    // eslint-disable-next-line @next/next/no-img-element -- plain markdown images
    return <img src={url} alt={alt} className="my-1 max-w-full rounded-lg" />;
  }

  if (failed) {
    return <span className="my-1 block text-xs text-[var(--farm-muted)]">图片加载失败</span>;
  }

  if (!objectUrl) {
    return (
      <span
        aria-label="加载图片中"
        className="my-1 block h-28 w-56 animate-pulse rounded-lg bg-[var(--farm-paper-deep)]"
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- blob URL, next/image not applicable
    <img
      src={objectUrl}
      alt={alt}
      className="my-1 block h-auto max-h-96 w-auto max-w-full cursor-zoom-in rounded-lg border border-[var(--farm-line)]/60"
      onClick={() => window.open(objectUrl, "_blank")}
    />
  );
}
