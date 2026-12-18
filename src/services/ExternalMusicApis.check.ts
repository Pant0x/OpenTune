export {};

import {
  buildLastFmSignature,
  md5Hex,
  normalizeLookupText,
  normalizeMatchToken,
  upgradeItunesArtworkUrl,
} from "./ExternalMusicApis";
import { buildGeniusSearchUrl } from "./GeniusService";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED (${message}): expected ${String(expected)}, got ${String(actual)}`);
  }
}

// RFC 1321 MD5 test vectors
assertEqual(md5Hex(""), "d41d8cd98f00b204e9800998ecf8427e", "md5 empty string");
assertEqual(md5Hex("abc"), "900150983cd24fb0d6963f7d28e17f72", "md5 abc");
assertEqual(md5Hex("message digest"), "f96b697d7cb7938d525a2f31aaf161d0", "md5 message digest");

// Last.fm signature excludes `format` and `callback` and sorts keys alphabetically
const sig = buildLastFmSignature(
  {
    track: "Believe",
    artist: "Cher",
    api_key: "key123",
    method: "track.scrobble",
    sk: "sess99",
    timestamp: "1700000000",
    format: "json",
  },
  "mysecret",
);
const expectedCanonical =
  "api_keykey123artistChermethodtrack.scrobblesksess99timestamp1700000000trackBelievemysecret";
assertEqual(sig, md5Hex(expectedCanonical), "Last.fm api_sig canonical order");

// iTunes high-res artwork URL upgrade
assertEqual(
  upgradeItunesArtworkUrl("https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/100x100bb.jpg", 600),
  "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/600x600bb.jpg",
  "iTunes 600x600 upgrade",
);
assertEqual(upgradeItunesArtworkUrl(null), null, "iTunes null url");

// Lookup cleaning & normalization
assertEqual(
  normalizeLookupText("Silk Facë (Official Visualizer) [HD]"),
  "Silk Facë",
  "normalizeLookupText strips brackets",
);
assertEqual(normalizeMatchToken("Yeat - Type Money"), "yeattypemoney", "normalizeMatchToken");
assertEqual(
  buildGeniusSearchUrl("Yeat, Lyfestyle Corporation", "HeliMAn"),
  "https://duckduckgo.com/?q=!ducky%20site%3Agenius.com%20Yeat%2C%20Lyfestyle%20Corporation%20HeliMAn",
  "Genius DuckDuckGo !ducky URL matches Liner 1:1",
);
