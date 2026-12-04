-- Besucherstatistik ohne Cookies (12/2026)
-- Besucher-Kennung = Hash aus Tages-Salz + IP + Browser (in der Funktion „stats“ berechnet, IP wird nie gespeichert,
-- Kennung wechselt jeden Tag). Nur Admin (service_role) liest.
create table if not exists public.analytics_events (
  id bigserial primary key,
  ts timestamptz not null default now(),
  vid text not null,
  path text not null default '/',
  ref text,
  lang text,
  dev text,
  app boolean not null default false,
  country text
);
create index if not exists analytics_events_ts on public.analytics_events (ts);
create index if not exists analytics_events_vid_ts on public.analytics_events (vid, ts);
alter table public.analytics_events enable row level security;

create table if not exists public.analytics_live (
  vid text primary key,
  path text,
  dev text,
  country text,
  app boolean not null default false,
  last_seen timestamptz not null default now()
);
create index if not exists analytics_live_seen on public.analytics_live (last_seen);
alter table public.analytics_live enable row level security;

-- Zusammenfassung für das Panel (Zeitzone Europe/Berlin)
create or replace function public.analytics_summary(p_days int default 30, p_tz text default 'Europe/Berlin')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 7), 365);
  v_lt timestamp := now() at time zone p_tz;
  v_today date := (now() at time zone p_tz)::date;
  v_month date := date_trunc('month', now() at time zone p_tz)::date;
  v_from timestamptz := ((least(v_today - v_days, (v_month - interval '1 month')::date, v_today - 14))::timestamp at time zone p_tz);
  r jsonb;
begin
  with ev as (
    select e.*, (e.ts at time zone p_tz) as lt, (e.ts at time zone p_tz)::date as d
    from analytics_events e where e.ts >= v_from
  ),
  rng as (select * from ev where d > v_today - v_days),
  od as (
    select (o.created_at at time zone p_tz)::date as d, count(*) as n
    from orders o where o.created_at >= v_from and not coalesce(o.test, false) and o.status in ('paid', 'fulfilled')
    group by 1
  ),
  live as (select * from analytics_live where last_seen > now() - interval '2 minutes')
  select jsonb_build_object(
    'live', (select count(*) from live),
    'livePages', coalesce((select jsonb_agg(x) from (select path, count(*) n from live group by path order by n desc limit 8) x), '[]'),
    'liveDev', coalesce((select jsonb_object_agg(coalesce(dev, '?'), n) from (select dev, count(*) n from live group by dev) x), '{}'),
    'today', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d = v_today),
    'yestSame', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d = v_today - 1 and lt::time <= v_lt::time),
    'yesterday', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d = v_today - 1),
    'week', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d > v_today - 7),
    'prevWeek', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d > v_today - 14 and d <= v_today - 7),
    'month', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev where d >= v_month),
    'prevMonth', (select jsonb_build_object('v', count(distinct vid), 'pv', count(*)) from ev
                  where d >= (v_month - interval '1 month')::date and lt < (v_lt - interval '1 month')),
    'series', (select jsonb_agg(jsonb_build_object('day', g::date, 'v', coalesce(s.v, 0), 'pv', coalesce(s.pv, 0), 'orders', coalesce(od.n, 0)) order by g)
               from generate_series(v_today - v_days + 1, v_today, interval '1 day') g
               left join (select d, count(distinct vid) v, count(*) pv from ev group by d) s on s.d = g::date
               left join od on od.d = g::date),
    'hours', (select jsonb_agg(jsonb_build_object('h', h, 'today', coalesce(t.n, 0), 'yest', coalesce(y.n, 0)) order by h)
              from generate_series(0, 23) h
              left join (select extract(hour from lt)::int hh, count(distinct vid) n from ev where d = v_today group by 1) t on t.hh = h
              left join (select extract(hour from lt)::int hh, count(distinct vid) n from ev where d = v_today - 1 group by 1) y on y.hh = h),
    'pages', coalesce((select jsonb_agg(x) from (select path, count(*) pv, count(distinct vid) v from rng group by path order by pv desc limit 12) x), '[]'),
    'refs', coalesce((select jsonb_agg(x) from (select coalesce(nullif(ref, ''), 'direct') ref, count(distinct vid) v from rng group by 1 order by v desc limit 10) x), '[]'),
    'langs', coalesce((select jsonb_agg(x) from (select coalesce(lang, '?') lang, count(distinct vid) v from rng group by 1 order by v desc limit 13) x), '[]'),
    'devs', coalesce((select jsonb_agg(x) from (select coalesce(dev, '?') dev, count(distinct vid) v from rng group by 1 order by v desc) x), '[]'),
    'countries', coalesce((select jsonb_agg(x) from (select country, count(distinct vid) v from rng where country is not null group by 1 order by v desc limit 12) x), '[]'),
    'appV', (select count(distinct vid) from rng where app),
    'rangeV', (select count(distinct vid) from rng),
    'rangePv', (select count(*) from rng),
    'bounce', (select round(100.0 * count(*) filter (where n = 1) / nullif(count(*), 0)) from (select vid, d, count(*) n from rng group by vid, d) b),
    'orders', (select coalesce(sum(n), 0) from od where d > v_today - v_days)
  ) into r;
  return r;
end;
$$;
revoke all on function public.analytics_summary(int, text) from public, anon, authenticated;
grant execute on function public.analytics_summary(int, text) to service_role;
