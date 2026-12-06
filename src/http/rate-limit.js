import { now, uuid } from '../util/ids.js';

const buckets = new Map();

export function rateLimit(key, { limit = 60, windowMs = 60_000 } = {}) {
  const t = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= t) {
    bucket = { count: 0, resetAt: t + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 20_000) {
    for (const [k, b] of buckets) if (b.resetAt <= t) buckets.delete(k);
  }
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    resetAt: bucket.resetAt,
    retryAfter: Math.max(1, Math.ceil((bucket.resetAt - t) / 1000)),
  };
}

export function resetRateLimits() {
  buckets.clear();
}
