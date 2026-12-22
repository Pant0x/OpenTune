import { tauriFetch } from "../datasource/youtube/tauriFetch";

type Verdict = "verified" | "rejected" | "unknown";
const cache = new Map<string, { verdict: Verdict; at: number }>();
const TTL = 1000 * 60 * 60 * 24;

function key(name: string) {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

async function fetchJson(url: string): Promise<any> {
  const res = await tauriFetch(url, { headers: { Accept: "application/json", "User-Agent": "OpenTune/2.0.3" } as any });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export async function verifyArtistName(name: string): Promise<Verdict> {
  const k = key(name);
  if (!k) return "rejected";
  const cached = cache.get(k);
  if (cached && Date.now() - cached.at < TTL) return cached.verdict;

  const clean = name.trim();
  // obvious junk fast reject
  if (/\b(topic|auto[- ]?generated|vevo|official channel|records? label|bootleg|fan made|nightcore|slowed|reverb|8d audio)\b/i.test(clean)) {
    cache.set(k, { verdict: "rejected", at: Date.now() });
    return "rejected";
  }

  try {
    // iTunes artist search
    const itunes = await fetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(clean)}&entity=musicArtist&limit=5`);
    const artists = Array.isArray(itunes?.results) ? itunes.results : [];
    const norm = k;
    const matched = artists.some((a: any) => String(a?.artistName ?? "").trim().toLowerCase().replace(/\s+/g, " ") === norm);
    if (matched) {
      cache.set(k, { verdict: "verified", at: Date.now() });
      return "verified";
    }
  } catch {
    // ignore
  }

  try {
    const deezer = await fetchJson(`https://api.deezer.com/search/artist?q=${encodeURIComponent(clean)}&limit=5`);
    const artists = Array.isArray(deezer?.data) ? deezer.data : [];
    const norm = k;
    const matched = artists.some((a: any) => String(a?.name ?? "").trim().toLowerCase().replace(/\s+/g, " ") === norm);
    if (matched) {
      cache.set(k, { verdict: "verified", at: Date.now() });
      return "verified";
    }
  } catch {
    // ignore
  }

  // Unknown: don't hard-reject real but niche artists; caller can decide.
  cache.set(k, { verdict: "unknown", at: Date.now() });
  return "unknown";
}

export async function filterVerifiedArtistNames(names: string[], limit = 20): Promise<Set<string>> {
  const out = new Set<string>();
  const checks = names.slice(0, limit).map(async (name) => {
    const verdict = await verifyArtistName(name);
    if (verdict !== "rejected") out.add(name);
  });
  await Promise.allSettled(checks);
  return out;
}
