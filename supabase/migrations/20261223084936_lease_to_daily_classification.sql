begin;
-- A conversion may preserve an honestly unknown operational handler. The guest
-- remains identified; ordinary booking creation still requires its approved handler.
alter table public.daily_bookings add column booking_agent_pending boolean not null default false;
alter table public.daily_bookings alter column customer_id drop not null,alter column booking_agent_id drop not null;
alter table public.daily_bookings add constraint daily_booking_identity_complete_or_pending check(
 (booking_agent_pending and customer_id is null and booking_agent_id is null and guest_customer_id is not null)
 or (not booking_agent_pending and customer_id is not null and booking_agent_id is not null));
create or replace function public.sync_daily_booking_agent_identity() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.booking_agent_pending then
  if new.customer_id is not null or new.booking_agent_id is not null or new.guest_customer_id is null then raise exception 'dailyBookingPendingIdentityInvalid'; end if;
 else
  new.booking_agent_id:=coalesce(new.booking_agent_id,new.customer_id);
  if new.booking_agent_id is null then raise exception 'dailyBookingAgentRequired'; end if;
 end if;
 return new;
end $$;
-- Validate a change to the pending flag or guest as well as the legacy fields.
drop trigger trg_sync_daily_booking_agent_identity on public.daily_bookings;
create trigger trg_sync_daily_booking_agent_identity before insert or update of customer_id,booking_agent_id,booking_agent_pending,guest_customer_id
 on public.daily_bookings for each row execute function public.sync_daily_booking_agent_identity();

create function public.convert_lease_to_daily_rpc(p_unit_id uuid,p_input jsonb,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare
 actor uuid:=auth.uid();prior private.rental_correction_requests%rowtype;u public.units%rowtype;c public.lease_contracts%rowtype;
 before_state jsonb;result jsonb;rent_ids uuid[];bill_ids uuid[];b_id uuid;r_id uuid;start_day date;end_day date;
 rent_total numeric;deposit_total numeric;gross numeric;price numeric;discount numeric;note text;
begin
 if private.rental_correction_allowed(p_unit_id) is not true
  or public.can_execute_operator_action('record_combined_lease_payment','L3') is not true
  or public.can_execute_operator_action('create_daily_booking','L2') is not true
 then raise exception 'rentalConversionDenied' using errcode='42501'; end if;
 if p_request_id is null or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>10000
  or exists(select from jsonb_object_keys(p_input) k where k not in('kind','expectedToken','contractId','checkIn','checkOut','agreedRentXof','depositXof','reason','inputSource','allowPendingHandler'))
  or p_input->>'kind' is distinct from 'lease_to_daily' or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or p_input->>'inputSource' is distinct from 'natural_language' or p_input->'allowPendingHandler' is distinct from 'true'::jsonb
  or length(btrim(coalesce(p_input->>'reason',''))) not between 10 and 500
  or coalesce(p_input->>'checkIn','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  or coalesce(p_input->>'checkOut','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  or jsonb_typeof(p_input->'agreedRentXof') is distinct from 'number' or jsonb_typeof(p_input->'depositXof') is distinct from 'number'
 then raise exception 'invalidRentalConversion'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rental-correction:'||p_request_id,0));
 select * into prior from private.rental_correction_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.unit_id<>p_unit_id or prior.input is distinct from p_input then raise exception 'requestIdConflict'; end if;
  return prior.result||jsonb_build_object('idempotent',true);
 end if;
 if exists(select from public.payments where request_id=p_request_id) then raise exception 'requestIdConflict'; end if;
 select * into strict u from public.units where id=p_unit_id for update;
 perform 1 from public.daily_bookings where unit_id=u.id order by id for update;
 perform 1 from public.lease_contracts where unit_id=u.id order by id for update;
 perform 1 from public.payments where unit_id=u.id order by id for update;
 perform 1 from public.receivables where unit_id=u.id order by id for update;
 perform 1 from public.ledger_entries where unit_id=u.id order by id for update;
 perform 1 from public.payment_receivable_allocations where payment_id in(select id from public.payments where unit_id=u.id) order by payment_id,receivable_id for update;
 perform 1 from public.unit_business_flags where unit_id=u.id order by business_type for update;
 perform 1 from public.cleaning_tasks where unit_id=u.id order by id for update;
 before_state:=public.rental_correction_review_rpc(u.id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then raise exception 'rentalCorrectionSnapshotChanged'; end if;
 select * into c from public.lease_contracts where id=(p_input->>'contractId')::uuid and unit_id=u.id;
 start_day:=(p_input->>'checkIn')::date;end_day:=(p_input->>'checkOut')::date;
 rent_total:=(p_input->>'agreedRentXof')::numeric;deposit_total:=(p_input->>'depositXof')::numeric;
 if c.id is null or c.status<>'active' or c.rent_currency<>'XOF' or c.payment_cycle<>'monthly' or c.actual_end_date is not null
  or c.expected_end_confirmed or c.start_date<>start_day or not isfinite(start_day) or not isfinite(end_day)
  or to_char(start_day,'YYYY-MM-DD')<>p_input->>'checkIn' or to_char(end_day,'YYYY-MM-DD')<>p_input->>'checkOut'
  or end_day<>(start_day+interval '2 month')::date or c.paid_through_date<>end_day-1
  or rent_total<>c.monthly_rent_xof*2 or rent_total<=0 or trunc(rent_total)<>rent_total or rent_total>999999999999
  or deposit_total<>c.deposit_amount_xof or deposit_total<=0 or not c.deposit_received
  or u.operational_condition<>'normal' or not u.occupancy_verified or u.construction_status<>'operational'
  or exists(select from public.lease_contracts where unit_id=u.id and id<>c.id and status='active')
  or exists(select from public.cleaning_tasks where unit_id=u.id and not is_completed)
  or exists(select from public.daily_bookings where unit_id=u.id and status<>'cancelled'
   and check_in<end_day and coalesce(actual_check_out,check_out,'infinity'::date)>start_day)
 then raise exception 'rentalConversionRequiresReview'; end if;
 select array_agg(id order by id) into rent_ids from public.payments where source_id=c.id and source_type='lease_rent';
 if cardinality(rent_ids)<>2 or (select count(*) from public.payments where source_id=c.id)<>3
  or (select coalesce(sum(amount),0) from public.payments where id=any(rent_ids))<>rent_total
  or (select coalesce(sum(amount),0) from public.payments where source_id=c.id and source_type='lease_deposit')<>deposit_total
  or exists(select from public.payments where source_id=c.id and (currency<>'XOF' or exchange_rate_to_xof<>1 or amount<=0 or reversal_of_payment_id is not null))
  or exists(select from public.payments p where p.source_id=c.id and
   (select count(*) from public.ledger_entries where payment_id=p.id)<>1)
 then raise exception 'rentalConversionMoneyRequiresReview'; end if;
 select array_agg(id order by id) into bill_ids from public.receivables where source_id=c.id and category='lease_rent' and status='paid';
 if cardinality(bill_ids)<>2 or (select sum(amount_xof) from public.receivables where id=any(bill_ids))<>rent_total
  or exists(select from public.receivables where id=any(bill_ids) and (paid_amount_xof<>amount_xof or currency<>'XOF'))
  or exists(select from public.payment_receivable_allocations where payment_id=any(rent_ids) and not(receivable_id=any(bill_ids)))
  or (select sum(amount_xof) from public.payment_receivable_allocations where payment_id=any(rent_ids))<>rent_total
  or exists(select from public.receivables where source_id=c.id and not(id=any(bill_ids)) and (paid_amount_xof<>0 or due_date<end_day))
 then raise exception 'rentalConversionAllocationRequiresReview'; end if;
 select default_price_xof into price from public.unit_business_flags where unit_id=u.id and business_type='daily_rental';
 gross:=price*(end_day-start_day);discount:=gross-rent_total;
 if price is null or price<=0 or trunc(price)<>price or discount<0 then raise exception 'rentalConversionPriceRequiresReview'; end if;
 note:='【两个月日租转类】'||btrim(p_input->>'reason')||'；原合同'||c.id||'；原月租'||c.monthly_rent_xof||'，两个月约定房费'||rent_total||'；原押金'||deposit_total||'仍按原押金付款单列，不计房费；经办人待补，未指定任何人；请求号'||p_request_id;
 b_id:=md5(p_request_id||':booking')::uuid;
 insert into public.daily_bookings(id,unit_id,customer_id,booking_agent_id,booking_agent_pending,guest_customer_id,guest_name,
 check_in,check_out,checkout_mode,nightly_price_xof,total_amount_xof,manual_discount_amount_xof,manual_discount_reason,
 final_amount_xof,prepaid_amount_xof,status,billing_status,notes,creation_request_id)
 values(b_id,u.id,null,null,true,c.customer_id,(select name from public.customers where id=c.customer_id),start_day,end_day,'fixed',price,gross,discount,
 '按用户确认两个月每月租金保留约定总价，普通日价不变',rent_total,rent_total,'checked_in','settled',note,p_request_id);
 insert into public.receivables(building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status,currency,
 service_period_start,service_period_end,service_period_source,service_period_confirmed_by)
 values(u.building_id,u.id,c.customer_id,'daily_booking',b_id,'daily_rental',u.unit_no||' 两个月日租约定房费',start_day,rent_total,rent_total,'paid','XOF',start_day,end_day-1,note,actor) returning id into r_id;
 -- Reclassify the existing rent cash, never duplicate it. Original identities,
 -- cash dates, amounts, methods, recording actors, request IDs and paper stay.
 update public.payments set source_type='daily_booking',source_id=b_id,notes=concat_ws(E'\n',nullif(notes,''),note||'；本笔原lease_rent收款转类，非再次收到。') where id=any(rent_ids);
 update public.ledger_entries set category='daily_rental',description=concat_ws(E'\n',nullif(description,''),note) where payment_id=any(rent_ids);
 update public.payment_receivable_allocations set receivable_id=r_id where payment_id=any(rent_ids);
 update public.receivables set status='cancelled',paid_amount_xof=0,notes=concat_ws(E'\n',nullif(notes,''),note||'；房费已转至日租应收'||r_id),updated_at=clock_timestamp() where source_id=c.id;
 update public.lease_contracts set status='terminated',source_reference=concat_ws(E'\n',nullif(source_reference,''),note||'；仅业务分类更正，非真实退房或退款。'),updated_at=clock_timestamp() where id=c.id;
 update public.unit_business_flags set is_enabled=true where unit_id=u.id and business_type='daily_rental';
 update public.units set status=case when status='sold' then status else 'daily_occupied'::public.unit_status end,updated_at=clock_timestamp() where id=u.id;
 -- Any unexpected trigger-side change must roll back the entire conversion.
 if exists(select from jsonb_array_elements(before_state->'state'->'payments') old_p
  left join public.payments live on live.id=(old_p->>'id')::uuid
  where (old_p->>'id')::uuid=any(rent_ids)
   and (live.id is null or (to_jsonb(live)-array['source_type','source_id','notes']) is distinct from
    (old_p-array['source_type','source_id','notes']) or live.source_type<>'daily_booking' or live.source_id<>b_id))
  or exists(select from jsonb_array_elements(before_state->'state'->'payments') old_p
   left join public.payments live on live.id=(old_p->>'id')::uuid
   where not((old_p->>'id')::uuid=any(rent_ids)) and to_jsonb(live) is distinct from old_p)
  or (select count(*) from public.payments where unit_id=u.id)<>jsonb_array_length(before_state->'state'->'payments')
 then raise exception 'rentalConversionUnexpectedPaymentChange'; end if;
 result:=jsonb_build_object('status','completed','requestId',p_request_id,'kind','lease_to_daily','actorId',actor,'unitId',u.id,
 'oldLeaseId',c.id,'bookingId',b_id,'receivableId',r_id,'reclassifiedPaymentIds',to_jsonb(rent_ids),'rentXof',rent_total,
 'depositXof',deposit_total,'cashAddedXof',0,'refundXof',0,'handlerPending',true,'idempotent',false);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),'lease_to_daily','unit',u.id,before_state,public.rental_correction_review_rpc(u.id),jsonb_build_object('request_id',p_request_id,'input',p_input,'result',result));
 insert into private.rental_correction_requests values(p_request_id,actor,u.id,p_input,result,clock_timestamp());
 return result;
end $$;
revoke all on function public.convert_lease_to_daily_rpc(uuid,jsonb,uuid) from public,anon,service_role;
grant execute on function public.convert_lease_to_daily_rpc(uuid,jsonb,uuid) to authenticated;
commit;
