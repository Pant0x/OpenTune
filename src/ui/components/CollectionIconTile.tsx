import { cn } from "@/lib/utils";
import { ClockIcon, HeartActiveIcon } from "@/ui/icons";

export type CollectionTileVariant = "liked" | "history" | "device";

export function FolderMusicNoteIcon({
  size = 24,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2zm6 6.5v5.25a2.25 2.25 0 1 1-1.5-2.12V10.5h3v1.5H16z" />
    </svg>
  );
}

const VARIANT_STYLES: Record<CollectionTileVariant, string> = {
  liked:
    "bg-[radial-gradient(circle_at_25%_20%,#ef4444_0%,#991b1b_52%,#450a0a_100%)]",
  history:
    "bg-[radial-gradient(circle_at_30%_25%,#52525b_0%,#27272a_55%,#141417_100%)]",
  device:
    "bg-[radial-gradient(circle_at_75%_25%,#147872_0%,#123f49_52%,#0c1f29_100%)]",
};

export function CollectionIconTile({
  variant,
  sizeClass = "size-10 rounded-xl",
  iconSize = 20,
  className,
}: {
  variant: CollectionTileVariant;
  sizeClass?: string;
  iconSize?: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden select-none shadow-sm",
        VARIANT_STYLES[variant],
        sizeClass,
        className,
      )}
    >
      {/* Soft diffused highlight matching Liner's collection artwork tiles */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -bottom-1/4 -right-1/4 size-3/4 rounded-full blur-xl opacity-55",
          variant === "liked" && "bg-red-400/50",
          variant === "history" && "bg-zinc-400/45",
          variant === "device" && "bg-teal-400/45",
        )}
      />
      <span className="relative z-10 flex items-center justify-center text-white/85 drop-shadow">
        {variant === "liked" && <HeartActiveIcon size={iconSize} />}
        {variant === "history" && <ClockIcon size={iconSize} />}
        {variant === "device" && <FolderMusicNoteIcon size={iconSize} />}
      </span>
    </div>
  );
}
