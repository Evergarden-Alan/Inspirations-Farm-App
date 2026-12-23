import test from "node:test";
import assert from "node:assert/strict";

import {
  cacheObjectUrl,
  clearAttachmentObjectUrls,
  getCachedObjectUrl,
} from "../src/lib/attachment-cache.ts";

test("cache eviction and replacement do not revoke URLs still used by mounted images", () => {
  const revoked = [];
  const originalRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url) => revoked.push(url);
  try {
    clearAttachmentObjectUrls();
    revoked.length = 0;

    cacheObjectUrl("/api/attachment?file=a.png", "blob:a1");
    cacheObjectUrl("/api/attachment?file=a.png", "blob:a2");
    assert.equal(getCachedObjectUrl("/api/attachment?file=a.png"), "blob:a2");
    assert.deepEqual(revoked, []);

    for (let index = 0; index < 41; index += 1) {
      cacheObjectUrl(`/api/attachment?file=${index}.png`, `blob:evict-${index}`);
    }
    assert.deepEqual(revoked, []);

    clearAttachmentObjectUrls();
    assert.equal(revoked.length, 40);
    assert.equal(revoked.includes("blob:a1"), false);
    assert.equal(getCachedObjectUrl("/api/attachment?file=a.png"), null);
  } finally {
    URL.revokeObjectURL = originalRevoke;
    clearAttachmentObjectUrls();
  }
});
