-- OpenTune v2.0.3 community listening stats + Tuners Playlists helpers
-- Run this in the Supabase SQL editor after 20260522_opentune_cloud_sync.sql.
-- Idempotent: safe to run more than once.

create extension if not exists pgcrypto;

-- Aggregated listening stats recorded from real OpenTune playback.
-- Rows are written/read only through the security-definer RPCs below.
create table if not exists public.opentune_listening_stats (
  listener_key text not null,
  kind text not null check (kind in ('track', 'album')),
  item_key text not null,
  payload jsonb not null default '{}'::jsonb,
  play_count bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (listener_key, kind, item_key)
);

create index if not exists opentune_listening_stats_kind_plays_idx
  on public.opentune_listening_stats(kind, play_count desc);
create index if not exists opentune_listening_stats_kind_updated_idx
  on public.opentune_listening_stats(kind, updated_at desc);

alter table public.opentune_listening_stats enable row level security;
-- No direct table policies: clients must go through the RPCs.

-- Record one track/album listen. Works signed-in or anonymously (client id hashed by the
-- client side into a random local device id; no email/account data is stored here).
create or replace function public.opentune_record_listening(
  p_kind text,
  p_item_key text,
  p_payload jsonb,
  p_client_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  listener text;
begin
  if p_kind is null or p_kind not in ('track', 'album') then
    raise exception 'Invalid listening kind';
  end if;
  if p_item_key is null or length(p_item_key) < 1 or length(p_item_key) > 300 then
    raise exception 'Invalid item key';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or length(p_payload::text) > 4000 then
    raise exception 'Invalid payload';
  end if;

  listener := coalesce(auth.uid()::text, nullif(left(coalesce(p_client_id, ''), 64), ''), 'anonymous');

  insert into public.opentune_listening_stats(listener_key, kind, item_key, payload, play_count, updated_at)
  values (listener, p_kind, p_item_key, p_payload, 1, now())
  on conflict (listener_key, kind, item_key) do update
    set play_count = public.opentune_listening_stats.play_count + 1,
        payload = excluded.payload,
        updated_at = now();
end;
$$;

grant execute on function public.opentune_record_listening(text, text, jsonb, text) to anon, authenticated;

-- Return the most-played community tracks/albums across all OpenTune listeners.
create or replace function public.opentune_get_community_top(
  p_kind text,
  p_limit integer default 24
)
returns table (
  item_key text,
  payload jsonb,
  total_plays bigint,
  listener_count bigint
)
language sql
security definer
stable
set search_path = public
as $$
  select
    s.item_key,
    (array_agg(s.payload order by s.updated_at desc))[1] as payload,
    sum(s.play_count)::bigint as total_plays,
    count(distinct s.listener_key)::bigint as listener_count
  from public.opentune_listening_stats s
  where s.kind = p_kind
  group by s.item_key
  order by sum(s.play_count) desc, count(distinct s.listener_key) desc, max(s.updated_at) desc
  limit greatest(1, least(coalesce(p_limit, 24), 60));
$$;

grant execute on function public.opentune_get_community_top(text, integer) to anon, authenticated;

-- Single-round-trip play report: records the played track and (when present) its album.
-- Keeps free-tier usage low by avoiding two RPC calls per song.
create or replace function public.opentune_record_play(
  p_track_key text,
  p_track_payload jsonb,
  p_album_key text default null,
  p_album_payload jsonb default null,
  p_client_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  listener text;
begin
  if p_track_key is null or length(p_track_key) < 1 or length(p_track_key) > 300 then
    raise exception 'Invalid track key';
  end if;
  if p_track_payload is null or jsonb_typeof(p_track_payload) <> 'object' or length(p_track_payload::text) > 4000 then
    raise exception 'Invalid track payload';
  end if;
  if p_album_key is not null and (length(p_album_key) < 1 or length(p_album_key) > 300) then
    raise exception 'Invalid album key';
  end if;
  if p_album_payload is not null and (jsonb_typeof(p_album_payload) <> 'object' or length(p_album_payload::text) > 4000) then
    raise exception 'Invalid album payload';
  end if;

  listener := coalesce(auth.uid()::text, nullif(left(coalesce(p_client_id, ''), 64), ''), 'anonymous');

  insert into public.opentune_listening_stats(listener_key, kind, item_key, payload, play_count, updated_at)
  values (listener, 'track', p_track_key, p_track_payload, 1, now())
  on conflict (listener_key, kind, item_key) do update
    set play_count = public.opentune_listening_stats.play_count + 1,
        payload = excluded.payload,
        updated_at = now();

  if p_album_key is not null and p_album_payload is not null then
    insert into public.opentune_listening_stats(listener_key, kind, item_key, payload, play_count, updated_at)
    values (listener, 'album', p_album_key, p_album_payload, 1, now())
    on conflict (listener_key, kind, item_key) do update
      set play_count = public.opentune_listening_stats.play_count + 1,
          payload = excluded.payload,
          updated_at = now();
  end if;
end;
$$;

grant execute on function public.opentune_record_play(text, jsonb, text, jsonb, text) to anon, authenticated;

-- Public Tuners Playlists feed with sanitized owner profile fields (no email exposure).
drop policy if exists "opentune_playlists_public_read" on public.opentune_playlists;
create policy "opentune_playlists_public_read"
  on public.opentune_playlists
  for select
  to anon, authenticated
  using (privacy = 'public' and is_deleted = false and track_count > 0);

create or replace function public.opentune_list_public_playlists(p_limit integer default 24)
returns table (
  id uuid,
  title text,
  description text,
  artwork_url text,
  source_kind text,
  source_url text,
  source_provider text,
  track_count integer,
  play_count bigint,
  save_count bigint,
  updated_at timestamptz,
  owner_id uuid,
  username text,
  avatar_url text
)
language sql
security definer
stable
set search_path = public
as $$
  select
    p.id,
    p.title,
    p.description,
    p.artwork_url,
    p.source_kind,
    p.source_url,
    p.source_provider,
    p.track_count,
    p.play_count,
    p.save_count,
    p.updated_at,
    p.owner_id,
    coalesce(
      nullif(btrim(u.raw_user_meta_data->>'username'), ''),
      nullif(btrim(u.raw_user_meta_data->>'display_name'), ''),
      nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
      'OpenTune User'
    ) as username,
    coalesce(
      nullif(btrim(u.raw_user_meta_data->>'avatar_url'), ''),
      nullif(btrim(u.raw_user_meta_data->>'picture'), '')
    ) as avatar_url
  from public.opentune_playlists p
  left join auth.users u on u.id = p.owner_id
  where p.privacy = 'public'
    and p.is_deleted = false
    and p.track_count > 0
    and coalesce(p.origin, 'created') <> 'saved'
    and p.title !~* '\m(topic|official artist|vevo)\M'
  order by p.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 24), 60));
$$;

grant execute on function public.opentune_list_public_playlists(integer) to anon, authenticated;

-- Keep the published_at timestamp tidy when a playlist becomes public.
create or replace function public.opentune_playlists_public_timestamp()
returns trigger
language plpgsql
as $$
begin
  if new.privacy = 'public' and new.published_at is null then
    new.published_at = now();
  elsif new.privacy <> 'public' then
    new.published_at = null;
  end if;
  return new;
end;
$$;

drop trigger if exists opentune_playlists_public_timestamp on public.opentune_playlists;
create trigger opentune_playlists_public_timestamp
before insert or update on public.opentune_playlists
for each row execute function public.opentune_playlists_public_timestamp();
