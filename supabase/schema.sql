-- =====================================================================
--  EventVote — Supabase schema
--  Run this whole file once in: Supabase Dashboard → SQL Editor → New query
--  It is idempotent enough to re-run after edits (functions are replaced).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
--  Tables
-- ---------------------------------------------------------------------
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.settings (
  id            int primary key default 1 check (id = 1),
  event_name    text not null default 'My Event',
  organizer     text,
  logo_url      text,
  brand_color   text not null default '#5b3df5',
  updated_at    timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict do nothing;

create table if not exists public.polls (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique
                     default lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
  title              text not null check (length(title) between 1 and 200),
  description        text,
  multiple           boolean not null default false,
  max_choices        int not null default 1 check (max_choices between 1 and 50),
  published          boolean not null default false,
  start_at           timestamptz,
  end_at             timestamptz,
  closed_at          timestamptz,
  results_top_n      int not null default 3 check (results_top_n >= 0),        -- 0 = show all
  results_visibility text not null default 'after_end'
                     check (results_visibility in ('after_end', 'live', 'admin_only')),
  show_vote_count    boolean not null default true,
  dedup_level        text not null default 'strict'
                     check (dedup_level in ('standard', 'strict')),
  require_code       boolean not null default false,
  max_votes_per_ip   int not null default 0 check (max_votes_per_ip >= 0),    -- 0 = unlimited
  ip_rate_per_min    int not null default 120 check (ip_rate_per_min >= 0),   -- 0 = unlimited
  logo_url           text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (end_at is null or start_at is null or end_at > start_at)
);

create table if not exists public.poll_options (
  id        uuid primary key default gen_random_uuid(),
  poll_id   uuid not null references public.polls(id) on delete cascade,
  label     text not null check (length(label) between 1 and 200),
  image_url text,
  position  int not null default 0
);
create index if not exists poll_options_poll_idx on public.poll_options(poll_id, position);

create table if not exists public.votes (
  id           bigint generated always as identity primary key,
  poll_id      uuid not null references public.polls(id) on delete cascade,
  device_token text not null,          -- random id persisted in 4 browser storages
  device_hash  text not null,          -- browser fingerprint (canvas/webgl/audio/…)
  hw_hash      text,                   -- cross-browser hardware fingerprint
  ip_hash      text,                   -- salted hash, raw IP is never stored
  code_id      uuid,
  platform     text,
  created_at   timestamptz not null default now(),
  constraint votes_one_per_device unique (poll_id, device_token)
);
create index if not exists votes_poll_hash_idx on public.votes(poll_id, device_hash);
create index if not exists votes_poll_ip_idx   on public.votes(poll_id, ip_hash);
create index if not exists votes_poll_time_idx on public.votes(poll_id, created_at);

create table if not exists public.vote_choices (
  vote_id   bigint not null references public.votes(id) on delete cascade,
  poll_id   uuid   not null references public.polls(id) on delete cascade,
  option_id uuid   not null references public.poll_options(id) on delete cascade,
  primary key (vote_id, option_id)
);
create index if not exists vote_choices_option_idx on public.vote_choices(poll_id, option_id);

create table if not exists public.vote_rejections (
  id         bigint generated always as identity primary key,
  poll_id    uuid references public.polls(id) on delete cascade,
  reason     text not null,
  ip_hash    text,
  created_at timestamptz not null default now()
);
create index if not exists vote_rejections_poll_idx on public.vote_rejections(poll_id, created_at);
create index if not exists vote_rejections_ip_idx   on public.vote_rejections(ip_hash, created_at);

create table if not exists public.access_codes (
  id         uuid primary key default gen_random_uuid(),
  poll_id    uuid not null references public.polls(id) on delete cascade,
  code       text not null,
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  unique (poll_id, code)
);

-- ---------------------------------------------------------------------
--  Row Level Security: voters never touch tables directly, only RPCs.
-- ---------------------------------------------------------------------
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

alter table public.admins          enable row level security;
alter table public.settings        enable row level security;
alter table public.polls           enable row level security;
alter table public.poll_options    enable row level security;
alter table public.votes           enable row level security;
alter table public.vote_choices    enable row level security;
alter table public.vote_rejections enable row level security;
alter table public.access_codes    enable row level security;

drop policy if exists admins_self_read on public.admins;
create policy admins_self_read on public.admins for select using (user_id = auth.uid());

drop policy if exists settings_read on public.settings;
create policy settings_read on public.settings for select using (true);
drop policy if exists settings_admin on public.settings;
create policy settings_admin on public.settings for update using (public.is_admin()) with check (public.is_admin());

do $$
declare t text;
begin
  foreach t in array array['polls','poll_options','votes','vote_choices','vote_rejections','access_codes'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all using (public.is_admin()) with check (public.is_admin())', t || '_admin', t);
  end loop;
end $$;

-- Belt and braces: anonymous visitors get no direct write access at all.
revoke insert, update, delete on all tables in schema public from anon;

-- ---------------------------------------------------------------------
--  Helpers
-- ---------------------------------------------------------------------
create or replace function public.poll_state(p public.polls) returns text
language sql stable as $$
  select case
    when not p.published                                   then 'draft'
    when p.closed_at is not null and p.closed_at <= now()  then 'ended'
    when p.start_at  is not null and now() < p.start_at    then 'upcoming'
    when p.end_at    is not null and now() >= p.end_at     then 'ended'
    else 'open'
  end;
$$;

-- Real client IP as seen by Supabase's gateway (never stored in clear).
create or replace function public.client_ip() returns text
language plpgsql stable as $$
declare h json; ip text;
begin
  begin
    h := current_setting('request.headers', true)::json;
  exception when others then
    return null;
  end;
  if h is null then return null; end if;
  ip := coalesce(h->>'cf-connecting-ip',
                 nullif(trim(split_part(h->>'x-forwarded-for', ',', 1)), ''),
                 h->>'x-real-ip');
  return ip;
end $$;

-- Proof-of-work difficulty (leading zero bits). ~16k hashes ≈ <1 s on a phone,
-- computed in the background while the voter reads the question.
create or replace function public.pow_bits() returns int language sql immutable as $$ select 14 $$;

create or replace function public.pow_ok(p_input text, p_bits int) returns boolean
language plpgsql immutable set search_path = public, extensions, pg_temp as $$
declare d bytea; full_bytes int := p_bits / 8; rest int := p_bits % 8; i int;
begin
  d := extensions.digest(convert_to(p_input, 'UTF8'), 'sha256');
  for i in 0 .. full_bytes - 1 loop
    if get_byte(d, i) <> 0 then return false; end if;
  end loop;
  if rest > 0 and (get_byte(d, full_bytes) >> (8 - rest)) <> 0 then return false; end if;
  return true;
end $$;

-- ---------------------------------------------------------------------
--  PUBLIC RPC: poll info for the voting page / screen
-- ---------------------------------------------------------------------
create or replace function public.get_poll_public(p_slug text, p_device_token text default null)
returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p public.polls; st text; s public.settings; voted boolean := false; total int;
begin
  select * into p from public.polls where slug = p_slug;
  select * into s from public.settings where id = 1;
  if not found or p.id is null then
    return json_build_object('found', false, 'server_now', now(),
      'settings', json_build_object('event_name', s.event_name, 'logo_url', s.logo_url, 'brand_color', s.brand_color));
  end if;
  st := public.poll_state(p);
  if p_device_token is not null then
    voted := exists (select 1 from public.votes v where v.poll_id = p.id and v.device_token = p_device_token);
  end if;
  select count(*) into total from public.votes where poll_id = p.id;

  return json_build_object(
    'found', true,
    'server_now', now(),
    'pow_bits', public.pow_bits(),
    'settings', json_build_object('event_name', s.event_name, 'organizer', s.organizer,
                                  'logo_url', s.logo_url, 'brand_color', s.brand_color),
    'poll', json_build_object(
      'id', p.id, 'slug', p.slug, 'title', p.title, 'description', p.description,
      'multiple', p.multiple, 'max_choices', p.max_choices,
      'start_at', p.start_at, 'end_at', coalesce(least(p.end_at, p.closed_at), p.end_at, p.closed_at),
      'state', st, 'require_code', p.require_code, 'logo_url', p.logo_url,
      'results_visibility', p.results_visibility, 'results_top_n', p.results_top_n,
      'show_vote_count', p.show_vote_count),
    'options', case when st in ('open','ended','upcoming') then (
        select coalesce(json_agg(json_build_object('id', o.id, 'label', o.label, 'image_url', o.image_url)
                                 order by o.position, o.label), '[]'::json)
        from public.poll_options o where o.poll_id = p.id) else '[]'::json end,
    'has_voted', voted,
    'total_votes', case when p.show_vote_count or public.is_admin() then total else null end
  );
end $$;

-- ---------------------------------------------------------------------
--  PUBLIC RPC: cast a vote (all anti-duplicate checks happen here)
-- ---------------------------------------------------------------------
create or replace function public.cast_vote(
  p_slug         text,
  p_option_ids   uuid[],
  p_device_token text,
  p_device_hash  text,
  p_hw_hash      text default null,
  p_code         text default null,
  p_pow_nonce    text default null,
  p_platform     text default null,
  p_automation   boolean default false
) returns json
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  p public.polls;
  st text;
  v_ip text := public.client_ip();
  v_ip_hash text;
  v_vote_id bigint;
  v_code_id uuid;
  v_n int;
  v_reason text;
begin
  select * into p from public.polls where slug = p_slug;
  if not found then
    return json_build_object('ok', false, 'error', 'not_found');
  end if;

  v_ip_hash := case when v_ip is null then null
                    else encode(extensions.digest(convert_to(v_ip || ':' || p.id::text, 'UTF8'), 'sha256'), 'hex') end;

  -- Rate limit per IP (flood protection). Not logged, to avoid log flooding.
  if p.ip_rate_per_min > 0 and v_ip_hash is not null then
    select count(*) into v_n from (
      select 1 from public.votes where poll_id = p.id and ip_hash = v_ip_hash and created_at > now() - interval '1 minute'
      union all
      select 1 from public.vote_rejections where poll_id = p.id and ip_hash = v_ip_hash and created_at > now() - interval '1 minute'
    ) x;
    if v_n >= p.ip_rate_per_min then
      return json_build_object('ok', false, 'error', 'rate_limited');
    end if;
  end if;

  st := public.poll_state(p);
  v_reason := case
    when st = 'draft' then 'not_found'
    when st = 'upcoming' then 'not_started'
    when st = 'ended' then 'ended'
    when p_device_token is null or length(p_device_token) not between 16 and 128 then 'bad_client'
    when p_device_hash  is null or length(p_device_hash)  not between 16 and 128 then 'bad_client'
    when coalesce(p_automation, false) then 'automation'
    when p_pow_nonce is null or length(p_pow_nonce) > 32
         or not public.pow_ok(p.id::text || ':' || p_device_token || ':' || p_pow_nonce, public.pow_bits()) then 'bad_pow'
    when p_option_ids is null or cardinality(p_option_ids) = 0 then 'no_choice'
    when cardinality(p_option_ids) <> (select count(distinct x) from unnest(p_option_ids) x) then 'invalid_choice'
    when (not p.multiple and cardinality(p_option_ids) > 1)
         or (p.multiple and cardinality(p_option_ids) > p.max_choices) then 'too_many_choices'
    when (select count(*) from public.poll_options where poll_id = p.id and id = any(p_option_ids))
         <> cardinality(p_option_ids) then 'invalid_choice'
    else null end;

  if v_reason is null then
    -- Serialize concurrent attempts from the same device / fingerprint.
    perform pg_advisory_xact_lock(hashtext(p.id::text || ':t:' || p_device_token));
    perform pg_advisory_xact_lock(hashtext(p.id::text || ':h:' || p_device_hash));

    if exists (select 1 from public.votes where poll_id = p.id and device_token = p_device_token) then
      v_reason := 'already_voted';
    elsif p.dedup_level = 'strict'
          and exists (select 1 from public.votes where poll_id = p.id and device_hash = p_device_hash) then
      v_reason := 'already_voted_fingerprint';
    elsif p.max_votes_per_ip > 0 and v_ip_hash is not null
          and (select count(*) from public.votes where poll_id = p.id and ip_hash = v_ip_hash) >= p.max_votes_per_ip then
      v_reason := 'ip_limit';
    elsif p.require_code then
      if p_code is null or length(trim(p_code)) = 0 then
        v_reason := 'code_required';
      else
        update public.access_codes set used_at = now()
          where poll_id = p.id and code = upper(trim(p_code)) and used_at is null
          returning id into v_code_id;
        if v_code_id is null then
          v_reason := case when exists (select 1 from public.access_codes
                                        where poll_id = p.id and code = upper(trim(p_code)))
                           then 'code_used' else 'code_invalid' end;
        end if;
      end if;
    end if;
  end if;

  if v_reason is not null then
    if v_reason not in ('not_found') then
      insert into public.vote_rejections (poll_id, reason, ip_hash) values (p.id, v_reason, v_ip_hash);
    end if;
    return json_build_object('ok', false, 'error', v_reason);
  end if;

  begin
    insert into public.votes (poll_id, device_token, device_hash, hw_hash, ip_hash, code_id, platform)
    values (p.id, p_device_token, p_device_hash, left(p_hw_hash, 128), v_ip_hash, v_code_id, left(p_platform, 40))
    returning id into v_vote_id;

    insert into public.vote_choices (vote_id, poll_id, option_id)
    select v_vote_id, p.id, x from unnest(p_option_ids) x;
  exception when unique_violation then
    insert into public.vote_rejections (poll_id, reason, ip_hash) values (p.id, 'already_voted', v_ip_hash);
    return json_build_object('ok', false, 'error', 'already_voted');
  end;

  return json_build_object('ok', true, 'vote_id', v_vote_id);
end $$;

-- ---------------------------------------------------------------------
--  Results (public when allowed, always for admins)
-- ---------------------------------------------------------------------
create or replace function public.get_results(p_slug text) returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p public.polls; st text; adm boolean := public.is_admin(); total int; total_choices int;
begin
  select * into p from public.polls where slug = p_slug;
  if not found then return json_build_object('visible', false, 'reason', 'not_found'); end if;
  st := public.poll_state(p);

  if not adm and (st = 'draft'
       or p.results_visibility = 'admin_only'
       or (p.results_visibility = 'after_end' and st <> 'ended')) then
    return json_build_object('visible', false, 'state', st, 'reason', 'hidden');
  end if;

  select count(*) into total from public.votes where poll_id = p.id;
  select count(*) into total_choices from public.vote_choices where poll_id = p.id;

  return json_build_object(
    'visible', true, 'state', st, 'is_admin', adm,
    'title', p.title, 'multiple', p.multiple,
    'top_n', p.results_top_n,
    'total_votes', total, 'total_choices', total_choices,
    'option_count', (select count(*) from public.poll_options where poll_id = p.id),
    'options', (
      select coalesce(json_agg(r order by r.votes desc, r.position), '[]'::json) from (
        select o.id, o.label, o.image_url, o.position,
               count(c.vote_id)::int as votes,
               case when total > 0 then round(count(c.vote_id) * 100.0 / total, 1) else 0 end as percent,
               rank() over (order by count(c.vote_id) desc)::int as rank
        from public.poll_options o
        left join public.vote_choices c on c.option_id = o.id
        where o.poll_id = p.id
        group by o.id
      ) r
      where adm or p.results_top_n = 0 or r.rank <= p.results_top_n
    )
  );
end $$;

-- ---------------------------------------------------------------------
--  ADMIN RPCs
-- ---------------------------------------------------------------------
create or replace function public.assert_admin() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
end $$;

create or replace function public.admin_list_polls() returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  return (
    select coalesce(json_agg(x order by x.created_at desc), '[]'::json) from (
      select p.*, public.poll_state(p) as state,
             (select count(*) from public.votes v where v.poll_id = p.id) as vote_count,
             (select count(*) from public.poll_options o where o.poll_id = p.id) as option_count
      from public.polls p
    ) x
  );
end $$;

create or replace function public.admin_get_poll(p_id uuid) returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  return (
    select json_build_object(
      'poll', (select row_to_json(p) from public.polls p where p.id = p_id),
      'options', (select coalesce(json_agg(o order by o.position), '[]'::json) from public.poll_options o where o.poll_id = p_id),
      'vote_count', (select count(*) from public.votes where poll_id = p_id))
  );
end $$;

-- Create or update a poll and its options atomically.
-- p = {id?, title, description, multiple, max_choices, published, start_at, end_at,
--      results_top_n, results_visibility, show_vote_count, dedup_level, require_code,
--      max_votes_per_ip, ip_rate_per_min, logo_url, options:[{id?, label, image_url?}]}
create or replace function public.admin_save_poll(p json) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; o json; i int := 0; keep uuid[] := '{}'; oid uuid;
begin
  perform public.assert_admin();
  if json_array_length(coalesce(p->'options', '[]'::json)) < 2 then
    raise exception 'A poll needs at least 2 options';
  end if;

  if v_id is null then
    insert into public.polls (title) values (p->>'title') returning id into v_id;
  end if;

  update public.polls set
    title              = p->>'title',
    description        = nullif(p->>'description', ''),
    multiple           = coalesce((p->>'multiple')::boolean, false),
    max_choices        = greatest(1, coalesce((p->>'max_choices')::int, 1)),
    published          = coalesce((p->>'published')::boolean, false),
    start_at           = nullif(p->>'start_at', '')::timestamptz,
    end_at             = nullif(p->>'end_at', '')::timestamptz,
    closed_at          = case when nullif(p->>'end_at', '')::timestamptz is distinct from end_at then null else closed_at end,
    results_top_n      = coalesce((p->>'results_top_n')::int, 3),
    results_visibility = coalesce(p->>'results_visibility', 'after_end'),
    show_vote_count    = coalesce((p->>'show_vote_count')::boolean, true),
    dedup_level        = coalesce(p->>'dedup_level', 'strict'),
    require_code       = coalesce((p->>'require_code')::boolean, false),
    max_votes_per_ip   = coalesce((p->>'max_votes_per_ip')::int, 0),
    ip_rate_per_min    = coalesce((p->>'ip_rate_per_min')::int, 120),
    logo_url           = nullif(p->>'logo_url', ''),
    updated_at         = now()
  where id = v_id;

  for o in select * from json_array_elements(p->'options') loop
    oid := nullif(o->>'id', '')::uuid;
    if oid is not null and exists (select 1 from public.poll_options where id = oid and poll_id = v_id) then
      update public.poll_options set label = o->>'label', image_url = nullif(o->>'image_url', ''), position = i
      where id = oid;
    else
      insert into public.poll_options (poll_id, label, image_url, position)
      values (v_id, o->>'label', nullif(o->>'image_url', ''), i) returning id into oid;
    end if;
    keep := keep || oid;
    i := i + 1;
  end loop;
  delete from public.poll_options where poll_id = v_id and not (id = any(keep));
  return v_id;
end $$;

create or replace function public.admin_duplicate_poll(p_id uuid) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n uuid;
begin
  perform public.assert_admin();
  insert into public.polls (title, description, multiple, max_choices, published, results_top_n,
       results_visibility, show_vote_count, dedup_level, require_code, max_votes_per_ip, ip_rate_per_min, logo_url)
  select left(title || ' (copy)', 200), description, multiple, max_choices, false, results_top_n,
       results_visibility, show_vote_count, dedup_level, require_code, max_votes_per_ip, ip_rate_per_min, logo_url
  from public.polls where id = p_id
  returning id into n;
  if n is null then raise exception 'poll not found'; end if;
  insert into public.poll_options (poll_id, label, image_url, position)
  select n, label, image_url, position from public.poll_options where poll_id = p_id;
  return n;
end $$;

-- Wipe all votes (and free all access codes) of a poll.
create or replace function public.admin_reset_poll(p_id uuid, p_reopen boolean default false) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  delete from public.votes where poll_id = p_id;              -- cascades to vote_choices
  delete from public.vote_rejections where poll_id = p_id;
  update public.access_codes set used_at = null where poll_id = p_id;
  if p_reopen then
    update public.polls set closed_at = null, start_at = null, end_at = null, updated_at = now() where id = p_id;
  end if;
end $$;

-- Timer control using SERVER time: start | close | extend | reopen
create or replace function public.admin_set_window(p_id uuid, p_action text, p_minutes int default null) returns json
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  if p_action = 'start' then
    update public.polls set published = true, start_at = now(), closed_at = null,
      end_at = case when coalesce(p_minutes, 0) > 0 then now() + make_interval(mins => p_minutes) else null end,
      updated_at = now() where id = p_id;
  elsif p_action = 'close' then
    update public.polls set closed_at = now(),
      end_at = case when end_at is null or end_at > now() then now() else end_at end,
      start_at = case when start_at is not null and start_at > now() - interval '1 second' then now() - interval '1 second' else start_at end,
      updated_at = now() where id = p_id;
  elsif p_action = 'extend' then
    update public.polls set closed_at = null,
      end_at = greatest(coalesce(end_at, now()), now()) + make_interval(mins => coalesce(p_minutes, 5)),
      updated_at = now() where id = p_id;
  else
    raise exception 'unknown action %', p_action;
  end if;
  return (select row_to_json(p) from public.polls p where id = p_id);
end $$;

create or replace function public.admin_generate_codes(p_id uuid, p_count int) returns int
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; made int := 0; c text; b bytea; k int;
begin
  perform public.assert_admin();
  if p_count < 1 or p_count > 5000 then raise exception 'count must be 1..5000'; end if;
  while made < p_count loop
    b := extensions.gen_random_bytes(8); c := '';
    for k in 0..7 loop c := c || substr(alphabet, (get_byte(b, k) % 32) + 1, 1); end loop;
    begin
      insert into public.access_codes (poll_id, code) values (p_id, c);
      made := made + 1;
    exception when unique_violation then null;
    end;
  end loop;
  return made;
end $$;

-- Rich statistics for the dashboard.
create or replace function public.admin_poll_stats(p_id uuid) returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p public.polls; total int;
begin
  perform public.assert_admin();
  select * into p from public.polls where id = p_id;
  if not found then raise exception 'poll not found'; end if;
  select count(*) into total from public.votes where poll_id = p_id;
  return json_build_object(
    'poll', row_to_json(p),
    'state', public.poll_state(p),
    'server_now', now(),
    'total_votes', total,
    'total_choices', (select count(*) from public.vote_choices where poll_id = p_id),
    'first_vote', (select min(created_at) from public.votes where poll_id = p_id),
    'last_vote',  (select max(created_at) from public.votes where poll_id = p_id),
    'unique_ips', (select count(distinct ip_hash) from public.votes where poll_id = p_id),
    'unique_fingerprints', (select count(distinct device_hash) from public.votes where poll_id = p_id),
    'suspected_duplicates', (
      select coalesce(sum(c - 1), 0) from (
        select count(*) c from public.votes where poll_id = p_id and hw_hash is not null and ip_hash is not null
        group by hw_hash, ip_hash, device_hash having count(*) > 1) d),
    'rejections', (
      select coalesce(json_object_agg(reason, n), '{}'::json) from (
        select reason, count(*) n from public.vote_rejections where poll_id = p_id group by reason) r),
    'platforms', (
      select coalesce(json_object_agg(pl, n), '{}'::json) from (
        select coalesce(platform, 'Unknown') pl, count(*) n from public.votes where poll_id = p_id group by 1) r),
    'timeline', (
      select coalesce(json_agg(json_build_object('t', m, 'n', n) order by m), '[]'::json) from (
        select date_trunc('minute', created_at) m, count(*) n from public.votes where poll_id = p_id group by 1) t),
    'codes', json_build_object(
      'total', (select count(*) from public.access_codes where poll_id = p_id),
      'used',  (select count(*) from public.access_codes where poll_id = p_id and used_at is not null)),
    'results', public.get_results(p.slug)
  );
end $$;

create or replace function public.admin_list_codes(p_id uuid) returns json
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  return (select coalesce(json_agg(json_build_object('code', code, 'used_at', used_at) order by created_at, code), '[]'::json)
          from public.access_codes where poll_id = p_id);
end $$;

-- ---------------------------------------------------------------------
--  Function permissions
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on function public.get_poll_public(text, text)  to anon, authenticated;
grant execute on function public.cast_vote(text, uuid[], text, text, text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.get_results(text)            to anon, authenticated;
grant execute on function public.is_admin()                   to anon, authenticated;
grant execute on function public.poll_state(public.polls)     to anon, authenticated;
grant execute on function public.admin_list_polls()           to authenticated;
grant execute on function public.admin_get_poll(uuid)         to authenticated;
grant execute on function public.admin_save_poll(json)        to authenticated;
grant execute on function public.admin_duplicate_poll(uuid)   to authenticated;
grant execute on function public.admin_reset_poll(uuid, boolean) to authenticated;
grant execute on function public.admin_set_window(uuid, text, int) to authenticated;
grant execute on function public.admin_generate_codes(uuid, int)   to authenticated;
grant execute on function public.admin_poll_stats(uuid)       to authenticated;
grant execute on function public.admin_list_codes(uuid)       to authenticated;

-- ---------------------------------------------------------------------
--  Storage bucket for the event logo (public read, admin write)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('branding', 'branding', true)
on conflict (id) do nothing;

drop policy if exists branding_admin_insert on storage.objects;
create policy branding_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'branding' and public.is_admin());
drop policy if exists branding_admin_update on storage.objects;
create policy branding_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'branding' and public.is_admin());
drop policy if exists branding_admin_delete on storage.objects;
create policy branding_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'branding' and public.is_admin());

-- =====================================================================
--  LAST STEP (once): make yourself admin. Create the user first in
--  Authentication → Users → Add user, then run (with your e-mail):
--
--  insert into public.admins (user_id)
--  select id from auth.users where email = 'you@example.com';
-- =====================================================================
