-- Table number per booking for its night (Richard, 21 Dec 2026). Reception does the
-- night's table plan, then sets a table on the bookings that need one (a vegetarian
-- on 16, a group of 8 on 42). Blank = unallocated, sit anywhere. Shown on the Door
-- card, the scan pop-up and the printed sheets so the door hands out the right slip.
alter table public.show_bookings
  add column if not exists table_number text;

alter table public.show_bookings
  drop constraint if exists show_bookings_table_number_len;
alter table public.show_bookings
  add constraint show_bookings_table_number_len
  check (table_number is null or char_length(table_number) between 1 and 20);
