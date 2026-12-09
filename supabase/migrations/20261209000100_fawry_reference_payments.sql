-- Fawry Reference payments: server-only payment records and explicit payment state.
alter table public.orders
  add column if not exists payment_status text not null default 'not_required',
  add column if not exists payment_provider text;

alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders add constraint orders_payment_status_check
  check (payment_status in ('not_required','pending','pending_manual','paid','failed','expired','cancelled','refunded'));

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  provider text not null check (provider = 'fawry'),
  method text not null check (method = 'PAYATFAWRY'),
  merchant_ref_num text not null unique,
  fawry_ref_number text unique,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'EGP' check (currency = 'EGP'),
  status text not null default 'pending' check (status in ('pending','paid','failed','expired','cancelled','refunded')),
  expires_at timestamptz,
  paid_at timestamptz,
  provider_response jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_status_created_at_idx on public.payments(status, created_at desc);

create table if not exists public.payment_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider = 'fawry'),
  provider_event_id text not null,
  payment_id uuid references public.payments(id) on delete set null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  constraint payment_events_provider_event_unique unique(provider, provider_event_id)
);
create index if not exists payment_events_payment_id_idx on public.payment_events(payment_id, received_at desc);

alter table public.payments enable row level security;
alter table public.payment_events enable row level security;
-- No client policies or grants: these tables are accessed only by server routes.
