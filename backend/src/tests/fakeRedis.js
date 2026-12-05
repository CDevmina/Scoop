'use strict';

// Just enough of the node-redis v4 client for the hold and rate-limit code,
// kept in memory. Expiry follows Date.now(), so tests can move the clock.
function createFakeRedis() {
  const strings = new Map(); // key -> { value, expiresAt }
  const zsets = new Map(); // key -> Map(member -> score)

  const live = (key) => {
    const entry = strings.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      strings.delete(key);
      return undefined;
    }
    return entry;
  };
  const zset = (key) => {
    if (!zsets.has(key)) zsets.set(key, new Map());
    return zsets.get(key);
  };
  const toScore = (v) => (v === '-inf' ? -Infinity : v === '+inf' ? Infinity : Number(v));

  return {
    async get(key) {
      const entry = live(key);
      return entry ? entry.value : null;
    },
    async set(key, value, opts = {}) {
      if (opts.NX && live(key)) return null;
      const expiresAt = opts.PX ? Date.now() + opts.PX : opts.EX ? Date.now() + opts.EX * 1000 : null;
      strings.set(key, { value: String(value), expiresAt });
      return 'OK';
    },
    async del(keys) {
      let n = 0;
      for (const key of [].concat(keys)) {
        if (live(key)) n += 1;
        strings.delete(key);
        if (zsets.delete(key)) n += 1;
      }
      return n;
    },
    async incr(key) {
      const entry = live(key);
      const value = (entry ? Number(entry.value) : 0) + 1;
      strings.set(key, { value: String(value), expiresAt: entry ? entry.expiresAt : null });
      return value;
    },
    async expire(key, seconds) {
      const entry = live(key);
      if (!entry) return false;
      entry.expiresAt = Date.now() + seconds * 1000;
      return true;
    },
    async ttl(key) {
      const entry = live(key);
      if (!entry) return -2;
      if (entry.expiresAt === null) return -1;
      return Math.ceil((entry.expiresAt - Date.now()) / 1000);
    },
    async zAdd(key, members) {
      const set = zset(key);
      for (const { score, value } of [].concat(members)) set.set(value, score);
      return [].concat(members).length;
    },
    async zRem(key, members) {
      const set = zset(key);
      let n = 0;
      for (const m of [].concat(members)) if (set.delete(m)) n += 1;
      return n;
    },
    async zRemRangeByScore(key, min, max) {
      const set = zset(key);
      let n = 0;
      for (const [m, score] of set) {
        if (score >= toScore(min) && score <= toScore(max)) {
          set.delete(m);
          n += 1;
        }
      }
      return n;
    },
    async zCard(key) {
      return zset(key).size;
    },
    async zRangeWithScores(key) {
      return [...zset(key)].sort((a, b) => a[1] - b[1]).map(([value, score]) => ({ value, score }));
    },
    // For assertions
    _keys() {
      return [...strings.keys()].filter((k) => live(k));
    },
  };
}

module.exports = { createFakeRedis };
