-- Cellar Relay — Durable Idempotency Table (Supabase / PostgreSQL)
-- Run this in your Supabase SQL Editor when enabling durable persistence.

create table if not exists public.relay_submissions (
  id uuid primary key default gen_random_uuid(),
  receipt_id text not null unique,
  operation_id text not null,
  idempotency_key text not null unique,
  application_id text not null default 'cellar-relay-web',
  form_id text not null default 'default',
  payload_hash text not null,
  payload_summary jsonb not null default '{}'::jsonb,
  client_created_at timestamptz not null default now(),
  accepted_at timestamptz not null default now(),
  status text not null default 'DELIVERED'
    check (status in ('DELIVERED', 'FAILED'))
);

create index if not exists idx_relay_submissions_app_form
  on public.relay_submissions (application_id, form_id, accepted_at desc);

-- Strict RLS: only server-side service_role access is permitted.
alter table public.relay_submissions enable row level security;

revoke all on table public.relay_submissions from anon, authenticated;
