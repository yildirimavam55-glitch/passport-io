-- passport.io – Pasaport Para (Guthaben im Kundenkonto) und „Freunde werben“ (12/2026)
-- Pasaport Para: Cashback in Prozent vom bezahlten Betrag (Standard 5 %, bei Aktionen z. B. 10 %),
--   wird erst nach Ablauf der Erstattungsfrist nutzbar, ist 1 Jahr gültig und wird nie ausgezahlt.
-- Freunde werben: Der Freund bekommt Rabatt auf die erste Bestellung, der Werbende Pasaport Para,
--   sobald die Bestellung des Freundes bezahlt ist (ebenfalls erst nach der Erstattungsfrist nutzbar).
-- Alles nur über Edge Functions (Service-Schlüssel): RLS an, keine Policies, Funktionen nicht öffentlich.

create table if not exists public.wallet_ledger (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  kind          text not null check (kind in ('cashback', 'referral', 'redeem', 'adjust')),
  amount_eur    numeric(10,2) not null,              -- + Gutschrift / − Einlösung
  remaining_eur numeric(10,2) not null default 0,    -- nur Gutschriften: noch nicht verbrauchter Rest
  order_id      uuid references public.orders(id) on delete set null,
  status        text not null default 'active' check (status in ('active', 'void')),
  available_at  timestamptz not null default now(),  -- vorher „vorgemerkt“ (Erstattungsfrist)
  expires_at    timestamptz,                         -- Gültigkeit (Standard 1 Jahr)
  meta          jsonb,
  note          text,
  created_by    text,
  created_at    timestamptz not null default now()
);
create index if not exists wallet_ledger_user on public.wallet_ledger (user_id, created_at desc);
-- je Bestellung höchstens ein Cashback und eine Empfehlungsprämie
create unique index if not exists wallet_ledger_once on public.wallet_ledger (order_id, kind) where kind in ('cashback', 'referral') and order_id is not null;
alter table public.wallet_ledger enable row level security;

create table if not exists public.referral_codes (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  code       text not null unique check (code ~ '^[A-Z0-9]{4,16}$'),
  created_at timestamptz not null default now()
);
alter table public.referral_codes enable row level security;

create table if not exists public.referrals (
  referred_id uuid primary key references auth.users(id) on delete cascade,
  referrer_id uuid not null references auth.users(id) on delete cascade,
  code        text,
  status      text not null default 'signed' check (status in ('signed', 'rewarded', 'void')),
  order_id    uuid references public.orders(id) on delete set null,
  created_at  timestamptz not null default now(),
  rewarded_at timestamptz,
  check (referred_id <> referrer_id)
);
create index if not exists referrals_referrer on public.referrals (referrer_id);
alter table public.referrals enable row level security;

alter table public.orders add column if not exists wallet_used numeric(10,2) not null default 0;      -- in Bestellwährung
alter table public.orders add column if not exists wallet_used_eur numeric(10,2) not null default 0;
alter table public.orders add column if not exists referral boolean not null default false;          -- Empfehlungsrabatt genutzt

-- Kontostand: nutzbar / vorgemerkt / nächster Ablauf
create or replace function public.wallet_balance(p_user uuid)
returns table (available numeric, pending numeric, next_expiry timestamptz, next_expiry_amount numeric)
language sql stable security definer set search_path = public as $$
  with c as (
    select remaining_eur, available_at, expires_at from public.wallet_ledger
     where user_id = p_user and amount_eur > 0 and status = 'active' and remaining_eur > 0
       and (expires_at is null or expires_at > now())
  ), nx as (
    select min(expires_at) e from c where available_at <= now()
  )
  select coalesce((select sum(remaining_eur) from c where available_at <= now()), 0),
         coalesce((select sum(remaining_eur) from c where available_at > now()), 0),
         (select e from nx),
         coalesce((select sum(remaining_eur) from c, nx where c.available_at <= now() and c.expires_at = nx.e), 0)
$$;

-- Einlösen: verbraucht nutzbares Guthaben (zuerst das, was am frühesten abläuft) – gesperrt gegen doppeltes Ausgeben
create or replace function public.wallet_redeem(p_user uuid, p_max numeric, p_order uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare r record; left_ numeric := round(greatest(p_max, 0), 2); take numeric; total numeric := 0; used jsonb := '[]'::jsonb;
begin
  if left_ <= 0 then return 0; end if;
  for r in select id, remaining_eur from public.wallet_ledger
            where user_id = p_user and amount_eur > 0 and status = 'active' and remaining_eur > 0
              and available_at <= now() and (expires_at is null or expires_at > now())
            order by expires_at nulls last, created_at
            for update
  loop
    exit when left_ <= 0;
    take := least(r.remaining_eur, left_);
    update public.wallet_ledger set remaining_eur = remaining_eur - take where id = r.id;
    used := used || jsonb_build_object('id', r.id, 'eur', take);
    total := total + take; left_ := left_ - take;
  end loop;
  if total > 0 then
    insert into public.wallet_ledger (user_id, kind, amount_eur, order_id, meta)
    values (p_user, 'redeem', -total, p_order, jsonb_build_object('used', used));
  end if;
  return total;
end $$;

-- Rückgabe bei Storno/Erstattung: eingelöstes Guthaben wieder auf die ursprünglichen Gutschriften
create or replace function public.wallet_restore(p_order uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare r record; u jsonb; total numeric := 0;
begin
  for r in select id, meta from public.wallet_ledger where order_id = p_order and kind = 'redeem' and status = 'active' for update loop
    for u in select * from jsonb_array_elements(coalesce(r.meta->'used', '[]'::jsonb)) loop
      update public.wallet_ledger set remaining_eur = remaining_eur + (u->>'eur')::numeric where id = (u->>'id')::uuid;
      total := total + (u->>'eur')::numeric;
    end loop;
    update public.wallet_ledger set status = 'void' where id = r.id;
  end loop;
  return total;
end $$;

revoke all on function public.wallet_balance(uuid) from public, anon, authenticated;
revoke all on function public.wallet_redeem(uuid, numeric, uuid) from public, anon, authenticated;
revoke all on function public.wallet_restore(uuid) from public, anon, authenticated;
