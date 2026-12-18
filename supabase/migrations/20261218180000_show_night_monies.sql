-- End of Night Monies Sheet (Joel, 18 Dec 2026): last step of the Door.
-- One sheet per island and show night. Door payments come from the existing
-- payment ledger; staff type five figures (reception cash and card, cash paid
-- out, counted cash, card terminal total). On Complete the Door lines are
-- frozen into door_snapshot so the PDF in Reports never changes afterwards.
-- Corrections reopen the sheet and are kept in history.
-- Additive only: new table, nothing existing is changed.

create table if not exists public.show_night_monies (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  show_date date not null,
  island text not null,
  status text not null default 'draft' check (status in ('draft', 'completed')),
  reception_cash numeric(12,2) check (reception_cash is null or reception_cash >= 0),
  reception_card numeric(12,2) check (reception_card is null or reception_card >= 0),
  cash_paid_out numeric(12,2) check (cash_paid_out is null or cash_paid_out >= 0),
  actual_cash numeric(12,2) check (actual_cash is null or actual_cash >= 0),
  actual_card numeric(12,2) check (actual_card is null or actual_card >= 0),
  door_snapshot jsonb,
  completed_by uuid references auth.users (id) on delete set null,
  completed_by_name text,
  completed_at timestamptz,
  history jsonb not null default '[]'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  updated_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, show_date, island)
);

create index if not exists show_night_monies_business_date_idx
  on public.show_night_monies (business_id, show_date desc);

alter table public.show_night_monies enable row level security;

-- Hub staff only (owner or a non-seller member); partners never see it.
drop policy if exists show_night_monies_staff on public.show_night_monies;
create policy show_night_monies_staff on public.show_night_monies
  for all to authenticated
  using (
    exists (select 1 from public.businesses b where b.id = show_night_monies.business_id and b.owner_id = (select auth.uid()))
    or exists (select 1 from public.show_ops_members m
      where m.business_id = show_night_monies.business_id and m.user_id = (select auth.uid()) and m.role <> 'seller')
  )
  with check (
    exists (select 1 from public.businesses b where b.id = show_night_monies.business_id and b.owner_id = (select auth.uid()))
    or exists (select 1 from public.show_ops_members m
      where m.business_id = show_night_monies.business_id and m.user_id = (select auth.uid()) and m.role <> 'seller')
  );

-- Same island scope as the other night tables.
drop policy if exists show_night_monies_island_scope on public.show_night_monies;
create policy show_night_monies_island_scope on public.show_night_monies
  as restrictive for all to authenticated
  using (private.show_ops_island_access(business_id, island))
  with check (private.show_ops_island_access(business_id, island));

-- Sheets are corrected, never deleted.
grant select, insert, update on public.show_night_monies to authenticated;
