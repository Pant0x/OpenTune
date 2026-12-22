-- OpenTune v2.0.3 cloud sync + community playlists
-- Run this in Supabase SQL editor.

create extension if not exists pgcrypto;

create table if not exists public.opentune_playlists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  client_id text,
  title text not null default 'Untitled Playlist',
  description text,
  artwork_url text,
  source_kind text not null default 'local', -- local | imported | community
  source_url text,
  source_provider text,
  origin text not null default 'created', -- created | imported | saved
  privacy text not null default 'private', -- private | public
  is_deleted boolean not null default false,
  track_count integer not null default 0,
  play_count bigint not null default 0,
  save_count bigint not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists opentune_playlists_owner_updated_idx
  on public.opentune_playlists(owner_id, updated_at desc);
create index if not exists opentune_playlists_public_idx
  on public.opentune_playlists(privacy, is_deleted, updated_at desc)
  where privacy = 'public' and is_deleted = false;

create table if not exists public.opentune_playlist_tracks (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.opentune_playlists(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  client_id text,
  position integer not null default 0,
  track jsonb not null,
  is_deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists opentune_playlist_tracks_playlist_idx
  on public.opentune_playlist_tracks(playlist_id, position, updated_at);
create index if not exists opentune_playlist_tracks_owner_updated_idx
  on public.opentune_playlist_tracks(owner_id, updated_at desc);

create table if not exists public.opentune_library_entries (
  owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null, -- liked_track | saved_album | followed_artist | saved_playlist
  item_key text not null,
  payload jsonb not null default '{}'::jsonb,
  is_deleted boolean not null default false,
  client_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, kind, item_key)
);

create index if not exists opentune_library_entries_owner_updated_idx
  on public.opentune_library_entries(owner_id, updated_at desc);

create table if not exists public.opentune_playlist_saves (
  playlist_id uuid not null references public.opentune_playlists(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (playlist_id, user_id)
);

alter table public.opentune_playlists enable row level security;
alter table public.opentune_playlist_tracks enable row level security;
alter table public.opentune_library_entries enable row level security;
alter table public.opentune_playlist_saves enable row level security;

-- Playlists: owner can do everything; anyone can read public, non-deleted playlists.
drop policy if exists "opentune_playlists_owner_all" on public.opentune_playlists;
create policy "opentune_playlists_owner_all"
  on public.opentune_playlists
  for all
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "opentune_playlists_public_read" on public.opentune_playlists;
create policy "opentune_playlists_public_read"
  on public.opentune_playlists
  for select
  to anon, authenticated
  using (privacy = 'public' and is_deleted = false);

-- Tracks: owner can do everything; anyone can read tracks for public playlists.
drop policy if exists "opentune_playlist_tracks_owner_all" on public.opentune_playlist_tracks;
create policy "opentune_playlist_tracks_owner_all"
  on public.opentune_playlist_tracks
  for all
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "opentune_playlist_tracks_public_read" on public.opentune_playlist_tracks;
create policy "opentune_playlist_tracks_public_read"
  on public.opentune_playlist_tracks
  for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.opentune_playlists p
      where p.id = playlist_id
        and p.privacy = 'public'
        and p.is_deleted = false
    )
  );

-- Library entries: owner only.
drop policy if exists "opentune_library_entries_owner_all" on public.opentune_library_entries;
create policy "opentune_library_entries_owner_all"
  on public.opentune_library_entries
  for all
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Playlist saves: user manages own save row; public counts are via RPC.
drop policy if exists "opentune_playlist_saves_owner_all" on public.opentune_playlist_saves;
create policy "opentune_playlist_saves_owner_all"
  on public.opentune_playlist_saves
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function public.opentune_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists opentune_playlists_touch_updated_at on public.opentune_playlists;
create trigger opentune_playlists_touch_updated_at
before update on public.opentune_playlists
for each row execute function public.opentune_touch_updated_at();

drop trigger if exists opentune_playlist_tracks_touch_updated_at on public.opentune_playlist_tracks;
create trigger opentune_playlist_tracks_touch_updated_at
before update on public.opentune_playlist_tracks
for each row execute function public.opentune_touch_updated_at();

drop trigger if exists opentune_library_entries_touch_updated_at on public.opentune_library_entries;
create trigger opentune_library_entries_touch_updated_at
before update on public.opentune_library_entries
for each row execute function public.opentune_touch_updated_at();

-- Increment play count for public playlists (safe to call anonymously).
create or replace function public.opentune_increment_playlist_play(target_playlist_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.opentune_playlists
  set play_count = coalesce(play_count, 0) + 1,
      updated_at = now()
  where id = target_playlist_id
    and privacy = 'public'
    and is_deleted = false;
end;
$$;

grant execute on function public.opentune_increment_playlist_play(uuid) to anon, authenticated;

-- Save/unsave a public playlist for the current user and keep counter in sync.
create or replace function public.opentune_set_playlist_saved(target_playlist_id uuid, should_save boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  if should_save then
    insert into public.opentune_playlist_saves(playlist_id, user_id)
    values (target_playlist_id, uid)
    on conflict do nothing;
  else
    delete from public.opentune_playlist_saves
    where playlist_id = target_playlist_id and user_id = uid;
  end if;

  update public.opentune_playlists
  set save_count = (
      select count(*) from public.opentune_playlist_saves s where s.playlist_id = target_playlist_id
    ),
    updated_at = now()
  where id = target_playlist_id;
end;
$$;

grant execute on function public.opentune_set_playlist_saved(uuid, boolean) to authenticated;
