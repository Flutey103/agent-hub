interface KvRecord {
  value: string;
  expiration?: number;
  metadata?: unknown;
}

interface KvGetOptions {
  type?: "text" | "json" | "arrayBuffer" | "stream";
}

interface KvPutOptions {
  expiration?: number;
  expirationTtl?: number;
  metadata?: unknown;
}

interface KvListOptions {
  prefix?: string;
  cursor?: string;
  limit?: number;
}

/** In-memory KV that honors expiration timestamps against Date.now(). */
export class MemoryKv {
  private records = new Map<string, KvRecord>();

  private alive(record: KvRecord | undefined): record is KvRecord {
    if (!record) return false;
    if (record.expiration !== undefined && record.expiration <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    return true;
  }

  private purge(key: string): KvRecord | undefined {
    const record = this.records.get(key);
    if (!this.alive(record)) {
      this.records.delete(key);
      return undefined;
    }
    return record;
  }

  async get(key: string, options?: KvGetOptions | "text" | "json"): Promise<unknown> {
    const record = this.purge(key);
    if (!record) return null;
    const type = typeof options === "string" ? options : options?.type ?? "text";
    if (type === "json") return JSON.parse(record.value);
    if (type === "arrayBuffer") return new TextEncoder().encode(record.value).buffer;
    return record.value;
  }

  async put(key: string, value: string, options?: KvPutOptions): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    let expiration: number | undefined;
    if (options?.expiration !== undefined) expiration = options.expiration;
    else if (options?.expirationTtl !== undefined) expiration = now + options.expirationTtl;
    this.records.set(key, { value: String(value), expiration, metadata: options?.metadata });
  }

  async delete(key: string): Promise<void> {
    this.records.delete(key);
  }

  async list(options?: KvListOptions): Promise<{
    keys: { name: string; expiration?: number; metadata?: unknown }[];
    list_complete: boolean;
    cursor?: string;
  }> {
    const prefix = options?.prefix ?? "";
    const limit = options?.limit ?? 1000;
    const names = [...this.records.keys()].filter((name) => name.startsWith(prefix)).sort();
    const start = options?.cursor ? Number(options.cursor) : 0;
    const slice = names.slice(start, start + limit);
    const keys = slice.flatMap((name) => {
      const record = this.purge(name);
      if (!record) return [];
      return [{ name, expiration: record.expiration, metadata: record.metadata }];
    });
    const next = start + slice.length;
    const listComplete = next >= names.length;
    return listComplete ? { keys, list_complete: true } : { keys, list_complete: false, cursor: String(next) };
  }

  keys(): string[] {
    return [...this.records.keys()].filter((key) => this.purge(key));
  }
}
