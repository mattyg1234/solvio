-- Refunds on amended bookings (Joel/Ruth, 19 Dec 2026).
-- When a booking is cut (fewer PAX, no bus) after the guest paid, the balance
-- goes below zero. The office can then record a refund as a MINUS payment in
-- the ledger, which brings the balance back to 0. Additive: only the payment
-- guard changes; normal payments behave exactly as before.
CREATE OR REPLACE FUNCTION private.show_ops_guard_payment_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b public.show_bookings%rowtype; v_paid numeric; v_external boolean;
begin
  select * into b from public.show_bookings where id=new.booking_id for update;
  if not found or b.business_id is distinct from new.business_id then
    raise exception 'SHOW_OPS_PAYMENT_BOOKING_MISMATCH';
  end if;
  if new.amount is null or new.amount::text in ('NaN','Infinity','-Infinity') then
    raise exception 'SHOW_OPS_INVALID_PAYMENT_AMOUNT';
  end if;
  if new.method='import' then
    -- A private nested trigger may materialize the existing opening basis.
    -- Browser clients may never manufacture or replace imported receipts.
    if current_setting('role',true) in ('authenticated','anon') and pg_trigger_depth()<2 then
      raise exception 'SHOW_OPS_IMPORT_SERVICE_ONLY';
    end if;
    if b.legacy_id is null or b.billing_mode<>'deposit' or new.amount<0
      or new.amount is distinct from round(b.total_cost-b.balance_remaining,2)
      or exists(select 1 from public.show_booking_payments where booking_id=b.id) then
      raise exception 'SHOW_OPS_OPENING_BALANCE_RECONCILIATION_REQUIRED';
    end if;
    return new;
  end if;
  if new.amount=0 then raise exception 'SHOW_OPS_INVALID_PAYMENT_AMOUNT'; end if;
  if new.amount<0 then
    -- Refund: office staff only, manual methods only, live deposit bookings,
    -- and never more than the guest has overpaid.
    if new.method not in ('cash','card','transfer','other') then
      raise exception 'SHOW_OPS_INVALID_PAYMENT_AMOUNT';
    end if;
    if (select auth.uid()) is not null
      and not private.show_ops_has_action(b.business_id,'office',array['bookings']) then
      raise exception using errcode='42501',message='Refunds require office and bookings access';
    end if;
    if b.billing_mode<>'deposit' or b.cancelled_at is not null then
      raise exception 'SHOW_OPS_BOOKING_NOT_COLLECTIBLE';
    end if;
    v_paid := private.show_ops_ensure_opening(b);
    if -new.amount > greatest(0,v_paid-b.total_cost) + 0.009 then
      raise exception 'SHOW_OPS_REFUND_EXCEEDS_OVERPAID';
    end if;
    return new;
  end if;
  -- A real provider receipt must remain recorded even if an old checkout link
  -- overpaid or a cancellation raced its arrival. Browser callers cannot use
  -- this exception to bypass the amount check.
  v_external := new.method='stripe' and current_setting('role',true) not in ('authenticated','anon');
  if b.billing_mode<>'deposit' or (b.cancelled_at is not null and not v_external) then
    raise exception 'SHOW_OPS_BOOKING_NOT_COLLECTIBLE';
  end if;
  v_paid := private.show_ops_ensure_opening(b);
  if not v_external and new.amount > greatest(0,b.total_cost-v_paid) then
    raise exception 'SHOW_OPS_PAYMENT_EXCEEDS_OUTSTANDING';
  end if;
  return new;
end;
$function$;
