/**
 * Shared compact track metadata badges ([E] Explicit and source platform indicators).
 */

import type { Track } from "../../datasource/types";
import { SoundCloudIcon, SpotifyIcon } from "@/ui/icons";
import { cn } from "@/lib/utils";

export function ExplicitBadge({ className }: { className?: string }) {
  return (
    <span
      title="Explicit"
      aria-label="Explicit"
      role="img"
      className={cn(
        "grid size-[15px] shrink-0 place-items-center rounded-[3px] bg-muted-foreground/85 text-[10px] font-bold leading-none text-background",
        className,
      )}
    >
      <span aria-hidden="true">E</span>
    </span>
  );
}

export function TrackSourceBadge({
  track,
  className,
}: {
  track: Pick<Track, "id" | "source" | "spotifyId">;
  className?: string;
}) {
  if (track.source === "soundcloud" || /^sc[:_]/i.test(track.id)) {
    return <SoundCloudIcon className={cn("text-muted-foreground/80", className)} />;
  }
  if (track.source === "spotify" || track.spotifyId) {
    return (
      <span title="Matched on Spotify" className={cn("inline-flex items-center shrink-0 text-muted-foreground/80", className)}>
        <SpotifyIcon size={12} aria-label="Spotify" />
      </span>
    );
  }
  return null;
}
