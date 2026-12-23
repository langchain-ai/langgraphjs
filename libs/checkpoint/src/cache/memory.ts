import { BaseCache, type CacheFullKey, type CacheNamespace } from "./base.js";

interface CacheEntry {
  enc: string;
  val: Uint8Array | string;
  exp: number | null;
}

export class InMemoryCache<V = unknown> extends BaseCache<V> {
  // Namespaces are lists of strings, so they need an encoding that keeps
  // segment boundaries: joining with a comma makes ["a,b"] and ["a", "b"]
  // the same namespace. Maps also keep keys like "__proto__" and "toString"
  // from colliding with Object prototype members.
  private cache = new Map<string, Map<string, CacheEntry>>();

  private namespaceKey(namespace: CacheNamespace): string {
    return JSON.stringify(namespace);
  }

  async get(keys: CacheFullKey[]): Promise<{ key: CacheFullKey; value: V }[]> {
    if (!keys.length) return [];
    const now = Date.now();
    return (
      await Promise.all(
        keys.map(
          async (fullKey): Promise<{ key: CacheFullKey; value: V }[]> => {
            const [namespace, key] = fullKey;
            const entries = this.cache.get(this.namespaceKey(namespace));
            const cached = entries?.get(key);

            if (cached) {
              if (cached.exp == null || now < cached.exp) {
                const value = await this.serde.loadsTyped(
                  cached.enc,
                  cached.val
                );
                return [{ key: fullKey, value }];
              } else {
                entries?.delete(key);
              }
            }

            return [];
          }
        )
      )
    ).flat();
  }

  async set(
    pairs: { key: CacheFullKey; value: V; ttl?: number }[]
  ): Promise<void> {
    const now = Date.now();
    for (const { key: fullKey, value, ttl } of pairs) {
      const [namespace, key] = fullKey;
      const namespaceKey = this.namespaceKey(namespace);
      const [enc, val] = await this.serde.dumpsTyped(value);
      const exp = ttl != null ? ttl * 1000 + now : null;

      let entries = this.cache.get(namespaceKey);
      if (!entries) {
        entries = new Map<string, CacheEntry>();
        this.cache.set(namespaceKey, entries);
      }
      entries.set(key, { enc, val, exp });
    }
  }

  async clear(namespaces: CacheNamespace[]): Promise<void> {
    if (!namespaces.length) {
      this.cache.clear();
      return;
    }

    for (const namespace of namespaces) {
      this.cache.delete(this.namespaceKey(namespace));
    }
  }
}
