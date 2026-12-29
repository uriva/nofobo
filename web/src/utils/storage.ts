import db from "../db.ts";

const URL_CACHE_TTL_MS = 5 * 60 * 1000;
const urlCache = new Map<string, { url: string; expiresAt: number }>();
const inflight = new Map<string, Promise<string>>();

export async function getStorageUrl(storagePath: string): Promise<string> {
  const now = Date.now();
  const cached = urlCache.get(storagePath);
  if (cached && cached.expiresAt > now) {
    return cached.url;
  }

  const existing = inflight.get(storagePath);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const { data } = await db.queryOnce(
        { $files: { $: { where: { path: storagePath } } } },
        { ruleParams: { path: storagePath } },
      );
      const url = data?.$files?.[0]?.url;
      if (url && typeof url === "string") {
        urlCache.set(storagePath, {
          url,
          expiresAt: Date.now() + URL_CACHE_TTL_MS,
        });
        return url;
      }
      throw new Error("Failed to get download URL");
    } catch (e) {
      console.error("Error getting storage URL:", e);
      throw new Error(`Failed to get storage URL for ${storagePath}`);
    } finally {
      inflight.delete(storagePath);
    }
  })();

  inflight.set(storagePath, promise);
  return promise;
}

export function extractPath(urlOrPath: string): string {
  if (!urlOrPath) return "";
  if (!urlOrPath.startsWith("http")) return urlOrPath;
  try {
    const decoded = decodeURIComponent(urlOrPath);
    const match = decoded.match(/((?:profiles|communities)\/[^?]+)/);
    if (match) return match[1];
  } catch {
    // ignore malformed URI encoding
  }
  return urlOrPath;
}
