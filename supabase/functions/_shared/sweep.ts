// Deletes prescription photos older than 24 hours from private storage. Logic lives here so it can be tested without Deno.
import { safeEqual } from './crypto.ts';

export type RxStore = {
  listFolders(offset: number, limit: number): Promise<{ name: string }[]>;
  listFiles(folder: string, offset: number, limit: number): Promise<{ name: string; created_at?: string | null }[]>;
  remove(paths: string[]): Promise<void>;                  // throws on failure
  sweep(): Promise<{ message: string } | null>;           // runs mediship_sweep(); returns the error, if any
};

const PAGE = 1000;
async function* pages<T>(get: (offset: number) => Promise<T[]>): AsyncGenerator<T> {
  for (let offset = 0; ; offset += PAGE) {
    const rows = await get(offset);
    for (const r of rows) yield r;
    if (rows.length < PAGE) return;
  }
}

export async function sweepRx(req: Request, d: { secret?: string; store: RxStore; maxAgeMs?: number }): Promise<Response> {
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!d.secret || !given || !safeEqual(given, d.secret)) return new Response('forbidden', { status: 403 });
  const cutoff = Date.now() - (d.maxAgeMs ?? 24 * 3600 * 1000);
  try {
    const err = await d.store.sweep();
    if (err) return Response.json({ error: 'database sweep failed' }, { status: 500 });
    let removed = 0;
    // Collect first, delete after: removing while paging would shift the offsets.
    const folders: string[] = [];
    for await (const f of pages((o) => d.store.listFolders(o, PAGE))) folders.push(f.name);
    for (const f of folders) {
      const old: string[] = [];
      for await (const x of pages((o) => d.store.listFiles(f, o, PAGE))) {
        if (x.created_at && new Date(x.created_at).getTime() < cutoff) old.push(`${f}/${x.name}`);
      }
      for (let i = 0; i < old.length; i += 100) { await d.store.remove(old.slice(i, i + 100)); removed += Math.min(100, old.length - i); }
    }
    return Response.json({ removed });
  } catch {
    return Response.json({ error: 'storage cleanup failed' }, { status: 500 });
  }
}
