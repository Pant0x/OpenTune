/**
 * Vercel Serverless streaming audio proxy for OpenTune Web.
 *
 * Streams audio bytes (with HTTP Range support) from allowlisted audio CDNs
 * so Web Audio API DSP (Slowed + Pitch shift, Reverb, 10-band EQ) runs on the
 * exact same origin without browser CORS tainting.
 */
import { Readable } from "node:stream";

const ALLOWED_AUDIO_HOST_SUFFIXES = [
  "googlevideo.com",
  "sndcdn.com",
  "soundcloud.com",
];

function isAllowedAudioUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_AUDIO_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Accept-Ranges, Content-Type",
  );

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const targetUrl = typeof req.query?.url === "string" ? req.query.url : "";
  if (!targetUrl) {
    return res.status(400).json({ error: "Missing 'url' query parameter" });
  }
  if (!isAllowedAudioUrl(targetUrl)) {
    return res.status(403).json({ error: "Audio host is not allowed" });
  }

  try {
    const upstreamHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    };
    if (req.headers.range) {
      upstreamHeaders.Range = req.headers.range;
    }

    const upstream = await fetch(targetUrl, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      headers: upstreamHeaders,
      redirect: "follow",
      signal:
        typeof AbortSignal !== "undefined" && AbortSignal.timeout
          ? AbortSignal.timeout(20000)
          : undefined,
    });

    res.status(upstream.status);
    for (const headerName of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "cache-control",
    ]) {
      const value = upstream.headers.get(headerName);
      if (value) res.setHeader(headerName, value);
    }
    if (!upstream.headers.get("accept-ranges")) {
      res.setHeader("Accept-Ranges", "bytes");
    }

    if (req.method === "HEAD" || !upstream.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on("error", () => {
      if (!res.headersSent) res.status(502);
      res.end();
    });
    nodeStream.pipe(res);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!res.headersSent) {
      res.status(502).json({ error: msg });
    } else {
      res.end();
    }
  }
}
