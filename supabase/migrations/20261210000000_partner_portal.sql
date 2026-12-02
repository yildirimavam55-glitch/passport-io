-- pasaport.io – Partner-Portal mit Login und Push-Benachrichtigungen (Lounge & Fast Track)
-- Partner meldet sich mit E-Mail/Passwort an (Einladung aus dem Panel), sieht nur eigene Buchungen.
-- Zugriff weiterhin nur über die Edge Function „partner“ (Service-Schlüssel); RLS ohne Policies.

alter table public.airport_partners add column if not exists user_id uuid unique references auth.users (id) on delete set null;
alter table public.airport_partners add column if not exists invited_at timestamptz;

-- Push-Abos (Web Push) je Partner-Gerät
create table if not exists public.partner_push (
  id          uuid primary key default gen_random_uuid(),
  partner_id  uuid not null references public.airport_partners (id) on delete cascade,
  endpoint    text not null unique check (char_length(endpoint) <= 1000),
  p256dh      text not null check (char_length(p256dh) <= 200),
  auth        text not null check (char_length(auth) <= 100),
  ua          text check (char_length(ua) <= 200),
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  fails       integer not null default 0
);
alter table public.partner_push enable row level security;
create index if not exists partner_push_partner_idx on public.partner_push (partner_id);

-- Frist von Hand im Panel geändert (sonst Flugzeit − Teslim süresi)
alter table public.airport_bookings add column if not exists due_manual boolean not null default false;

-- „Frist läuft bald ab“-Hinweis nur einmal je Buchung
alter table public.airport_bookings add column if not exists urgent_at timestamptz;
create index if not exists airport_bookings_partner_idx on public.airport_bookings (partner_id, travel_date desc);
