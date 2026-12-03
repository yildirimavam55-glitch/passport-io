-- Stripe: Kassen-Sitzung je Bestellung (payment_ref = PaymentIntent für Erstattungen)
alter table public.orders add column if not exists payment_session text;
create index if not exists orders_payment_session_idx on public.orders (payment_session);
