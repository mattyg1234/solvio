-- Special nights: which pick-ups the coach does on each extra one-off night
-- (Joel, 21 Dec 2026). date -> resorts, [] = no bus. Null/missing date = every
-- stop when the night is off the show's regular days.
alter table public.show_products
  add column if not exists extra_night_buses jsonb;
