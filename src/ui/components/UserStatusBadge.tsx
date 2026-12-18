import { cn } from "@/lib/utils";
import {
  USER_STATUS_OPTIONS,
  type UserPresenceStatus,
} from "../../lib/userStatus";

interface UserStatusBadgeProps {
  status?: UserPresenceStatus;
  size?: number;
  cutoutColor?: string;
  className?: string;
  title?: string;
}

/**
 * Discord-style OpenTune status icon badge (`online`, `idle`, `dnd`, `invisible`).
 */
export function UserStatusBadge({
  status = "online",
  size = 14,
  cutoutColor = "#141416",
  className,
  title,
}: UserStatusBadgeProps) {
  const meta = USER_STATUS_OPTIONS.find((item) => item.value === status) ?? USER_STATUS_OPTIONS[0];

  return (
    <span
      role="img"
      aria-label={meta.label}
      title={title ?? meta.label}
      style={{
        width: size,
        height: size,
        backgroundColor: cutoutColor,
      }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full p-[2px] select-none",
        className,
      )}
    >
      <svg
        viewBox="0 0 16 16"
        className="size-full overflow-visible"
        aria-hidden="true"
      >
        {status === "online" && (
          <circle cx="8" cy="8" r="7" fill="#23a55a" />
        )}
        {status === "idle" && (
          <path
            d="M9.6 1.25A6.9 6.9 0 0 0 2.05 11.45 6.9 6.9 0 0 0 14.75 9.6 5.25 5.25 0 0 1 9.6 1.25Z"
            fill="#f0b232"
          />
        )}
        {status === "dnd" && (
          <>
            <circle cx="8" cy="8" r="7" fill="#f23f43" />
            <rect x="3.5" y="6.65" width="9" height="2.7" rx="1.35" fill={cutoutColor} />
          </>
        )}
        {status === "invisible" && (
          <>
            <circle cx="8" cy="8" r="5.5" fill="none" stroke="#80848e" strokeWidth="3" />
          </>
        )}
      </svg>
    </span>
  );
}

interface UserStatusMenuProps {
  value: UserPresenceStatus;
  onChange: (next: UserPresenceStatus) => void;
  onClose?: () => void;
  className?: string;
}

export function UserStatusMenu({
  value,
  onChange,
  onClose,
  className,
}: UserStatusMenuProps) {
  return (
    <div
      role="menu"
      aria-label="Set online status"
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "w-64 rounded-2xl border border-white/10 bg-[#18181c] p-1.5 shadow-2xl backdrop-blur-xl",
        className,
      )}
    >
      <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        Online status
      </div>
      <div className="flex flex-col gap-0.5">
        {USER_STATUS_OPTIONS.map((option) => {
          const isSelected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={isSelected}
              onClick={() => {
                onChange(option.value);
                onClose?.();
              }}
              className={cn(
                "flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer",
                isSelected
                  ? "bg-white/[0.1] text-foreground"
                  : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
              )}
            >
              <UserStatusBadge
                status={option.value}
                size={16}
                cutoutColor="#18181c"
                className="mt-0.5"
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-xs font-semibold leading-tight">{option.label}</span>
                <span className="text-[10px] text-muted-foreground leading-snug mt-0.5">
                  {option.description}
                </span>
              </div>
              {isSelected && (
                <span className="mt-1 size-1.5 shrink-0 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
