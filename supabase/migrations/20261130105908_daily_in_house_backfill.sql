begin;

-- Extend the existing administrator-only, actor/payload-bound transaction.
-- Keep completed historical backfills and their saved replay results unchanged.
-- Do not introduce an arbitrary SQL or privileged-key business endpoint.
do $migration$
declare definition text; branch text; start_at integer; end_at integer; item record;
begin
  definition := pg_get_functiondef('private.finance_operation(text,jsonb,uuid)'::regprocedure);
  start_at := strpos(definition, '  elsif p_operation=''daily_backfill'' then');
  end_at := strpos(definition, E'  else\n    select * into strict b from public.daily_bookings where id=b.id for update;');
  if start_at=0 or end_at<=start_at then raise exception 'daily_backfill_branch_drift'; end if;
  branch := substring(definition from start_at for end_at-start_at);
  for item in select * from (values
    ($old$    start_date:=(p_input->>'checkIn')::date;$old$,
     $new$    if (p_operation='daily_backfill_in_house' and coalesce(p_input->>'stayStatus','')<>'checked_in')
      or (p_operation='daily_backfill' and p_input->>'stayStatus'='checked_in') then
      raise exception 'invalidBackfillPayload'; end if;
    if p_input ? 'stayStatus' and (jsonb_typeof(p_input->'stayStatus') is distinct from 'string'
      or p_input->>'stayStatus' not in ('checked_in','checked_out')) then
      raise exception 'invalidBackfillPayload'; end if;
    if p_operation='daily_backfill_in_house' and (
      jsonb_typeof(p_input->'checkIn') is distinct from 'string' or jsonb_typeof(p_input->'checkOut') is distinct from 'string'
      or p_input->>'checkIn' !~ '^\d{4}-\d{2}-\d{2}$' or p_input->>'checkOut' !~ '^\d{4}-\d{2}-\d{2}$')
      then raise exception 'invalidBackfillPayload'; end if;
    start_date:=(p_input->>'checkIn')::date;$new$),
    ($old$or start_date>=current_date or end_date>current_date$old$,
     $new$or start_date>=current_date
      or (coalesce(p_input->>'stayStatus','checked_out')='checked_out' and end_date>current_date)
      or (p_input->>'stayStatus'='checked_in' and end_date<current_date)$new$),
    ($old$    perform 1 from public.units where id=unit for update;$old$,
     $new$    select * into strict u from public.units where id=unit for update;
    if p_input->>'stayStatus'='checked_in' then
      -- Same room lock as ordinary creation/check-in; read fresh room state
      -- after waiting, before checking occupancy or posting any money.
      if amount>9007199254740991 or total>9007199254740991 then raise exception 'invalidBackfillPayload'; end if;
      if u.building_id is distinct from building then raise exception 'financeRecordChanged'; end if;
      perform 1 from public.customers where id=(p_input->>'customerId')::uuid for share;
      if exists(select 1 from public.customers where id=(p_input->>'customerId')::uuid and coalesce(is_blacklisted,false))
        then raise exception 'invalidBookingAgent'; end if;
      perform 1 from public.unit_business_flags where unit_id=unit and business_type='daily_rental' for update;
      if not private.daily_rental_enabled(unit) then raise exception 'dailyRentalNotEnabledForUnit'; end if;
      if u.status='maintenance' or u.operational_condition='maintenance' then raise exception 'unitMaintenance'; end if;
      if u.status='locked' or u.operational_condition='locked' then raise exception 'unitLocked'; end if;
      if u.status='leased' or exists(select 1 from public.lease_contracts where unit_id=unit and status='active')
        then raise exception 'longLeaseConflict'; end if;
      if u.status='cleaning_pending' or exists(select 1 from public.cleaning_tasks where unit_id=unit and not is_completed)
        then raise exception 'cleaningPending'; end if;
      if u.status='daily_occupied' or exists(select 1 from public.daily_bookings where unit_id=unit and status='checked_in')
        then raise exception 'backfillUnitOccupied'; end if;
      before_data:=jsonb_build_object('unit',to_jsonb(u));
    end if;$new$),
    ($old$billing_status,status,actual_check_out,notes)$old$,
     $new$billing_status,status,actual_check_out,notes,creation_request_id)$new$),
    ($old$end,'checked_out',end_date,
      '[历史补录] '||trim(p_input->>'reason')||coalesce(' — '||nullif(p_input->>'notes',''),'')) returning * into b;$old$,
     $new$end,coalesce(p_input->>'stayStatus','checked_out'),
      case when p_input->>'stayStatus'='checked_in' then null else end_date end,
      '[历史补录] '||trim(p_input->>'reason')||coalesce(' — '||nullif(p_input->>'notes',''),''),
      case when p_input->>'stayStatus'='checked_in' then p_request_id end) returning * into b;$new$),
    ($old$    entity:=b.id; result:=jsonb_build_object('success',true,'data',public.daily_booking_operation_snapshot(b.id,unit));$old$,
     $new$    if p_input->>'stayStatus'='checked_in' then
      perform public.daily_sync_booking_finance_tx(b.id);
      -- Preserve ownership status for sold units enabled for daily management.
      update public.units set status=case when u.status='sold' then 'sold'::public.unit_status else 'daily_occupied'::public.unit_status end,
        updated_at=now() where id=unit;
    end if;
    entity:=b.id; result:=jsonb_build_object('success',true,'data',public.daily_booking_operation_snapshot(b.id,unit));$new$)
  ) changes(old_text,new_text)
  loop
    if strpos(branch,item.old_text)=0 then raise exception 'daily_in_house_backfill_drift'; end if;
    branch := replace(branch,item.old_text,item.new_text);
  end loop;
  definition := substring(definition from 1 for start_at-1) || branch || substring(definition from end_at);
  -- A separate allowlisted operation makes a new client fail closed on an old
  -- database, rather than silently recording an occupied stay as checked out.
  for item in select * from (values
    ($old$'sale_terminate','daily_backfill','daily_sync','daily_undo_checkin'$old$,
     $new$'sale_terminate','daily_backfill','daily_backfill_in_house','daily_sync','daily_undo_checkin'$new$),
    ($old$elsif p_operation='daily_backfill' then$old$,
     $new$elsif p_operation in ('daily_backfill','daily_backfill_in_house') then$new$),
    ($old$case when p_operation='daily_backfill' then 'daily_booking_backfill'$old$,
     $new$case when p_operation in ('daily_backfill','daily_backfill_in_house') then 'daily_booking_backfill'$new$)
  ) changes(old_text,new_text)
  loop
    if strpos(definition,item.old_text)=0 then raise exception 'daily_in_house_backfill_dispatch_drift'; end if;
    definition := replace(definition,item.old_text,item.new_text);
  end loop;
  execute definition;
end $migration$;

commit;
