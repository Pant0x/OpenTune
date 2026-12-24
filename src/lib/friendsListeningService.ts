import { useEffect, useState } from "react";
import { supabase } from "./supabaseClient";
import { getStoredProfile } from "./authProfile";
import { getUserStatus, type UserPresenceStatus } from "./userStatus";
import type { Track } from "../datasource/types";
import { playerController } from "../player/playerStore";

export interface FriendTrackInfo {
  id: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
}

export interface FriendActivity {
  id: string;
  username: string;
  handle?: string;
  discordHandle?: string;
  avatarUrl?: string;
  isPlaying: boolean;
  track?: FriendTrackInfo;
  context?: {
    type: "playlist" | "album" | "artist" | "track";
    name: string;
  };
  timestamp: number;
  isOnline: boolean;
  status?: UserPresenceStatus;
  isCustom?: boolean;
}

import { getAppSetting, setAppSetting } from "../internal/appSettings";

const SETTINGS_KEY = "opentune:listening-activity:settings";
const CUSTOM_FRIENDS_KEY = "opentune:listening-activity:custom-friends";
const ACTIVITY_CHANGED_EVENT = "opentune:listening-activity:changed";

interface ListeningSettings {
  enabled: boolean;
  sharingEnabled: boolean;
}

function getStoredSettings(): ListeningSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {
    enabled: true,
    sharingEnabled: true,
  };
}

function saveStoredSettings(settings: ListeningSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
  } catch {}
  void setAppSetting(SETTINGS_KEY, settings);
}

function getStoredCustomFriends(): FriendActivity[] {
  try {
    const raw = localStorage.getItem(CUSTOM_FRIENDS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

function saveStoredCustomFriends(friends: FriendActivity[]) {
  try {
    localStorage.setItem(CUSTOM_FRIENDS_KEY, JSON.stringify(friends));
    window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
  } catch {}
  void setAppSetting(CUSTOM_FRIENDS_KEY, friends);
}

export async function hydrateFriendsListeningSettings(): Promise<void> {
  try {
    const storedSettings = await getAppSetting<ListeningSettings>(SETTINGS_KEY);
    if (storedSettings && typeof storedSettings.enabled === "boolean") {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(storedSettings));
    }
    const storedFriends = await getAppSetting<FriendActivity[]>(CUSTOM_FRIENDS_KEY);
    if (Array.isArray(storedFriends)) {
      localStorage.setItem(CUSTOM_FRIENDS_KEY, JSON.stringify(storedFriends));
    }
    window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
  } catch {}
}

class FriendsListeningService {
  private settings: ListeningSettings = getStoredSettings();
  private customFriends: FriendActivity[] = getStoredCustomFriends();
  private peerFriends: Map<string, FriendActivity> = new Map();
  private realtimeChannel: any = null;
  private currentTrackState: Track | null = null;
  private isCurrentlyPlaying = false;

  constructor() {
    if (typeof window !== "undefined") {
      this.syncRealtimeWithSettings();
      this.initPlayerSubscription();
      window.addEventListener("opentune:user-status:changed", () => {
        void this.broadcastCurrentPresence();
      });
    }
  }

  /**
   * The presence socket is the only long-lived connection this service owns. Keep it in
   * step with the feature toggle instead of holding it open for the whole app lifetime:
   * when listening activity is turned off we drop the channel entirely, and turning it
   * back on reconnects. Sharing being off only untracks our own presence; the channel
   * stays so friends are still visible.
   */
  private syncRealtimeWithSettings() {
    if (!this.settings.enabled) {
      this.teardownRealtime();
      return;
    }
    this.initRealtime();
  }

  private teardownRealtime() {
    const channel = this.realtimeChannel;
    this.realtimeChannel = null;
    this.peerFriends = new Map();
    if (!channel) return;
    try {
      void channel.untrack()?.catch?.(() => {});
    } catch {}
    try {
      void supabase?.removeChannel(channel)?.catch?.(() => {});
    } catch {}
    window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
  }

  private initRealtime() {
    if (!supabase || this.realtimeChannel) return;

    try {
      this.realtimeChannel = supabase.channel("opentune-presence-room", {
        config: { presence: { key: "online-users" } },
      });

      this.realtimeChannel
        .on("presence", { event: "sync" }, () => {
          const state = this.realtimeChannel.presenceState();
          const currentProfile = getStoredProfile();
          const newPeers = new Map<string, FriendActivity>();

          for (const key of Object.keys(state)) {
            const presences = state[key] as any[];
            for (const presence of presences) {
              if (presence.userId && presence.userId !== currentProfile?.id) {
                newPeers.set(presence.userId, {
                  id: presence.userId,
                  username: presence.username || "OpenTune User",
                  handle: presence.handle,
                  discordHandle: presence.discordHandle,
                  avatarUrl: presence.avatarUrl,
                  isPlaying: presence.status === "invisible" ? false : Boolean(presence.isPlaying),
                  track: presence.track,
                  context: presence.context,
                  timestamp: presence.timestamp || Date.now(),
                  isOnline: presence.status !== "invisible",
                  status: presence.status ?? "online",
                });
              }
            }
          }

          const previousPeers = this.peerFriends;
          const changed =
            newPeers.size !== previousPeers.size
            || [...newPeers].some(([id, peer]) => {
              const old = previousPeers.get(id);
              return (
                !old
                || old.track?.id !== peer.track?.id
                || old.isPlaying !== peer.isPlaying
                || old.status !== peer.status
                || old.timestamp !== peer.timestamp
              );
            });
          this.peerFriends = newPeers;
          // Presence sync fires on every join/leave in the room; only real changes should
          // re-render every consumer of the activity list.
          if (changed) window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
        })
        .subscribe(async (status: string) => {
          if (status === "SUBSCRIBED") {
            await this.broadcastCurrentPresence();
          }
        });
    } catch (err) {
      console.warn("[friends] Realtime presence setup:", err);
    }
  }

  private initPlayerSubscription() {
    try {
      playerController.subscribe(() => {
        const state = playerController.getState();
        const nextTrack = state.currentTrack;
        const nextPlaying = state.status === "playing";

        if (
          this.currentTrackState?.id !== nextTrack?.id ||
          this.isCurrentlyPlaying !== nextPlaying
        ) {
          this.currentTrackState = nextTrack;
          this.isCurrentlyPlaying = nextPlaying;
          void this.broadcastCurrentPresence();
        }
      });
    } catch {}
  }

  public async broadcastCurrentPresence() {
    const userStatus = getUserStatus();
    if (!this.realtimeChannel || !this.settings.sharingEnabled || !this.settings.enabled || userStatus === "invisible") {
      if (this.realtimeChannel) {
        try {
          await this.realtimeChannel.untrack();
        } catch {}
      }
      return;
    }

    const profile = getStoredProfile();
    if (!profile) return;

    const track = this.currentTrackState;
    try {
      await this.realtimeChannel.track({
        userId: profile.id,
        username: profile.username,
        handle: profile.handle,
        discordHandle: profile.discordHandle,
        avatarUrl: profile.avatarUrl,
        status: userStatus,
        isPlaying: this.isCurrentlyPlaying,
        track: track
          ? {
              id: track.id,
              title: track.title,
              artist: track.artist,
              album: track.album,
              artworkUrl: track.artworkUrl,
            }
          : undefined,
        timestamp: Date.now(),
      });
    } catch (err) {
      console.warn("[friends] Broadcast presence failed:", err);
    }
  }

  public getSettings(): ListeningSettings {
    return this.settings;
  }

  public setSettings(patch: Partial<ListeningSettings>) {
    this.settings = { ...this.settings, ...patch };
    saveStoredSettings(this.settings);
    this.syncRealtimeWithSettings();
    void this.broadcastCurrentPresence();
  }

  public getFriendsList(): FriendActivity[] {
    if (!this.settings.enabled) return [];

    const result: FriendActivity[] = [];
    const addedUsernames = new Set<string>();

    // 1. Custom friends added by the user
    for (const custom of this.customFriends) {
      // Check if this friend is currently online in the presence room
      let livePeer: FriendActivity | undefined;
      for (const peer of this.peerFriends.values()) {
        if (
          peer.username.toLowerCase() === custom.username.toLowerCase() ||
          peer.id === custom.id
        ) {
          livePeer = peer;
          break;
        }
      }

      if (livePeer) {
        result.push({
          ...custom,
          isPlaying: livePeer.isPlaying,
          track: livePeer.track,
          context: livePeer.context,
          avatarUrl: livePeer.avatarUrl || custom.avatarUrl,
          isOnline: livePeer.isOnline,
          status: livePeer.status ?? "online",
          timestamp: livePeer.timestamp,
        });
      } else {
        result.push(custom);
      }
      addedUsernames.add(custom.username.toLowerCase());
    }

    // 2. Real online peers connected to the same live room
    for (const peer of this.peerFriends.values()) {
      if (!addedUsernames.has(peer.username.toLowerCase())) {
        result.push(peer);
      }
    }

    // Sort: Currently playing first, then newest timestamp
    return result.sort((a, b) => {
      if (a.isPlaying && !b.isPlaying) return -1;
      if (!a.isPlaying && b.isPlaying) return 1;
      return b.timestamp - a.timestamp;
    });
  }

  private matchesTarget(
    friend: FriendActivity,
    target: { id?: string; handle?: string; username?: string },
  ): boolean {
    if (target.id && friend.id === target.id) return true;
    const targetHandle = target.handle?.replace(/^@+/, "").trim().toLowerCase();
    if (targetHandle) {
      if (friend.handle?.toLowerCase() === targetHandle) return true;
      if (friend.username.toLowerCase() === targetHandle) return true;
    }
    const targetName = target.username?.trim().toLowerCase();
    if (targetName && friend.username.toLowerCase() === targetName) return true;
    return false;
  }

  public hasFriend(target: { id?: string; handle?: string; username?: string }): boolean {
    return this.customFriends.some((f) => this.matchesTarget(f, target));
  }

  public findPeerOrFriend(target: { id?: string; handle?: string; username?: string }): FriendActivity | null {
    for (const peer of this.peerFriends.values()) {
      if (this.matchesTarget(peer, target)) return peer;
    }
    return this.customFriends.find((f) => this.matchesTarget(f, target)) ?? null;
  }

  public addCustomFriend(
    name: string,
    avatarUrl?: string,
    extra?: { id?: string; handle?: string; discordHandle?: string },
  ) {
    const trimmed = name.trim();
    const cleanHandle = extra?.handle?.replace(/^@+/, "").trim().toLowerCase();
    if (!trimmed && !cleanHandle) return;
    const displayName = trimmed || cleanHandle || "Friend";

    const livePeer = this.findPeerOrFriend({
      id: extra?.id,
      handle: cleanHandle,
      username: displayName,
    });

    const newFriend: FriendActivity = {
      id: extra?.id || livePeer?.id || `friend-${cleanHandle || Date.now()}`,
      username: livePeer ? livePeer.username : displayName,
      handle: cleanHandle || livePeer?.handle || displayName.toLowerCase().replace(/[^a-z0-9_.-]/g, ""),
      discordHandle: extra?.discordHandle || livePeer?.discordHandle,
      avatarUrl:
        avatarUrl ||
        livePeer?.avatarUrl ||
        `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(cleanHandle || displayName)}`,
      isPlaying: livePeer ? livePeer.isPlaying : false,
      track: livePeer?.track,
      context: livePeer?.context,
      timestamp: livePeer ? livePeer.timestamp : Date.now(),
      isOnline: Boolean(livePeer?.isOnline),
      isCustom: true,
    };

    // Prevent duplicate
    this.customFriends = [
      newFriend,
      ...this.customFriends.filter(
        (f) => !this.matchesTarget(f, { id: newFriend.id, handle: newFriend.handle, username: newFriend.username }),
      ),
    ];
    saveStoredCustomFriends(this.customFriends);
  }

  public removeCustomFriend(id: string) {
    this.customFriends = this.customFriends.filter((f) => f.id !== id);
    saveStoredCustomFriends(this.customFriends);
  }

  public removeFriendByTarget(target: { id?: string; handle?: string; username?: string }) {
    this.customFriends = this.customFriends.filter((f) => !this.matchesTarget(f, target));
    saveStoredCustomFriends(this.customFriends);
  }
}

export const friendsListeningService = new FriendsListeningService();

export function useFriendsActivity() {
  const [, setVersion] = useState(0);

  useEffect(() => {
    const handleUpdate = () => setVersion((v) => v + 1);
    window.addEventListener(ACTIVITY_CHANGED_EVENT, handleUpdate);
    return () => window.removeEventListener(ACTIVITY_CHANGED_EVENT, handleUpdate);
  }, []);

  const settings = friendsListeningService.getSettings();
  const friends = friendsListeningService.getFriendsList();

  return {
    settings,
    friends,
    setSettings: (patch: Partial<ListeningSettings>) => friendsListeningService.setSettings(patch),
    addFriend: (
      name: string,
      avatarUrl?: string,
      extra?: { id?: string; handle?: string; discordHandle?: string },
    ) => friendsListeningService.addCustomFriend(name, avatarUrl, extra),
    removeFriend: (id: string) => friendsListeningService.removeCustomFriend(id),
    removeFriendByTarget: (target: { id?: string; handle?: string; username?: string }) =>
      friendsListeningService.removeFriendByTarget(target),
    hasFriend: (target: { id?: string; handle?: string; username?: string }) =>
      friendsListeningService.hasFriend(target),
  };
}
