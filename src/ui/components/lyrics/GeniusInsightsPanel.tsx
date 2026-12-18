import { useEffect } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CloseIcon } from "@/ui/icons";
import type { Track } from "../../../datasource/types";
import type { GeniusSongInsights } from "../../../services/GeniusService";

interface GeniusInsightsPanelProps {
  open: boolean;
  onClose: () => void;
  track: Track;
  insights: GeniusSongInsights | null;
  isLoading: boolean;
}

export function GeniusInsightsPanel({
  open,
  onClose,
  track,
  insights,
  isLoading,
}: GeniusInsightsPanelProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const fallbackSearchUrl = `https://genius.com/search?q=${encodeURIComponent(`${track.artist} ${track.title}`.trim())}`;
  const targetUrl = insights?.url || fallbackSearchUrl;
  const hasMetadata = Boolean(
    insights &&
      (insights.about ||
        insights.writers.length > 0 ||
        insights.producers.length > 0 ||
        insights.annotations.length > 0),
  );

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-20 px-4 pointer-events-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Genius insights for ${track.title}`}
    >
      <div
        className="w-[min(460px,calc(100vw-2rem))] max-h-[min(74vh,640px)] flex flex-col overflow-hidden rounded-2xl bg-neutral-950/92 backdrop-blur-2xl border border-white/15 shadow-[0_24px_80px_rgba(0,0,0,0.75)] text-white"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-6 px-2 items-center justify-center rounded-md bg-[#FFFF64] text-[11px] font-black tracking-tight text-black shrink-0">
              GENIUS
            </span>
            <span className="truncate text-sm font-semibold text-white/90">
              {insights?.title || track.title}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void openUrl(targetUrl)}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 hover:bg-white/20 px-3 py-1 text-xs font-medium text-white/90 transition-colors cursor-pointer"
              title="Open full page on Genius"
            >
              <span>Open</span>
              <span aria-hidden="true">↗</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex size-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white/75 hover:text-white transition-colors cursor-pointer"
              aria-label="Close Genius insights"
            >
              <CloseIcon size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-sm">
          {isLoading && (
            <div className="space-y-3 py-2" aria-busy="true" aria-label="Loading Genius insights">
              <div className="h-4 w-1/3 rounded bg-white/15 animate-pulse" />
              <div className="h-3.5 w-full rounded bg-white/10 animate-pulse" />
              <div className="h-3.5 w-5/6 rounded bg-white/10 animate-pulse" />
              <div className="h-20 w-full rounded-xl bg-white/10 animate-pulse mt-4" />
              <div className="h-20 w-full rounded-xl bg-white/10 animate-pulse" />
            </div>
          )}

          {!isLoading && insights && (
            <>
              {(insights.artist || insights.album || insights.releaseDate) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-white/70">
                  {insights.artist && (
                    <span className="rounded-full bg-white/10 px-2.5 py-1 font-medium text-white/90">
                      {insights.artist}
                    </span>
                  )}
                  {insights.album && (
                    <span className="rounded-full bg-white/8 px-2.5 py-1">
                      Album: {insights.album}
                    </span>
                  )}
                  {insights.releaseDate && (
                    <span className="rounded-full bg-white/8 px-2.5 py-1">
                      {insights.releaseDate}
                    </span>
                  )}
                </div>
              )}

              {insights.about && (
                <section className="space-y-1.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#FFFF64]/90">
                    About
                  </h3>
                  <p className="text-[13px] leading-relaxed text-white/85 whitespace-pre-line">
                    {insights.about}
                  </p>
                </section>
              )}

              {(insights.writers.length > 0 || insights.producers.length > 0) && (
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-white/5 border border-white/10 p-3.5">
                  {insights.writers.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-white/50">
                        Writers
                      </span>
                      <p className="text-xs leading-relaxed text-white/90">
                        {insights.writers.join(", ")}
                      </p>
                    </div>
                  )}
                  {insights.producers.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-white/50">
                        Producers
                      </span>
                      <p className="text-xs leading-relaxed text-white/90">
                        {insights.producers.join(", ")}
                      </p>
                    </div>
                  )}
                </section>
              )}

              {insights.annotations.length > 0 && (
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#FFFF64]/90">
                    Verified & Top Annotations
                  </h3>
                  <div className="space-y-2.5">
                    {insights.annotations.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl bg-white/6 border border-white/10 p-3.5 space-y-2"
                      >
                        {item.fragment && (
                          <blockquote className="border-l-2 border-[#FFFF64] pl-2.5 text-xs font-semibold italic text-white/90">
                            “{item.fragment}”
                          </blockquote>
                        )}
                        <p className="text-[13px] leading-relaxed text-white/80 whitespace-pre-line">
                          {item.explanation}
                        </p>
                        {(item.verified || item.votes > 0) && (
                          <div className="flex items-center gap-2 text-[11px] text-white/50">
                            {item.verified && (
                              <span className="rounded bg-[#FFFF64]/15 px-1.5 py-0.5 font-semibold text-[#FFFF64]">
                                Verified
                              </span>
                            )}
                            {item.votes > 0 && <span>+{item.votes} votes</span>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {!hasMetadata && (
                <div className="rounded-xl bg-white/5 border border-white/10 p-4 text-center space-y-3">
                  <p className="text-xs text-white/70">
                    Found this song on Genius, but detailed annotations are unavailable in the preview.
                  </p>
                  <button
                    type="button"
                    onClick={() => void openUrl(targetUrl)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#FFFF64] px-4 py-1.5 text-xs font-bold text-black hover:brightness-95 transition cursor-pointer"
                  >
                    <span>View on Genius</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                </div>
              )}
            </>
          )}

          {!isLoading && !insights && (
            <div className="rounded-xl bg-white/5 border border-white/10 p-5 text-center space-y-3">
              <p className="text-xs text-white/70">
                No Genius song entry matched “{track.title}”.
              </p>
              <button
                type="button"
                onClick={() => void openUrl(fallbackSearchUrl)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FFFF64] px-4 py-1.5 text-xs font-bold text-black hover:brightness-95 transition cursor-pointer"
              >
                <span>Search on Genius</span>
                <span aria-hidden="true">↗</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
