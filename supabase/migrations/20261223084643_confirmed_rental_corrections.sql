begin;
create table private.rental_correction_requests (
 request_id uuid primary key,actor_id uuid not null references auth.users(id),unit_id uuid not null references public.units(id),
 input jsonb not null,result jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table private.rental_correction_requests enable row level security;
revoke all on private.rental_correction_requests from public,anon,authenticated,service_role;
create function private.rental_correction_allowed(p_unit uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (auth.jwt()->>'role')='authenticated' and coalesce(public.has_app_role('admin'),false)
 and exists(select 1 from public.units u join public.buildings b on b.id=u.building_id join public.projects p on p.id=b.project_id
 where u.id=p_unit and p.code='SACSI' and public.can_access_unit(u.id) and public.can_access_project(p.id));
$$;
revoke all on function private.rental_correction_allowed(uuid) from public,anon,authenticated,service_role;
create function public.rental_correction_review_rpc(p_unit_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare state jsonb;
begin
 if private.rental_correction_allowed(p_unit_id) is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
 select jsonb_build_object('unit',to_jsonb(u),
 'bookings',coalesce((select jsonb_agg(to_jsonb(d) order by id) from public.daily_bookings d where unit_id=u.id),'[]'),
 'leases',coalesce((select jsonb_agg(to_jsonb(c) order by id) from public.lease_contracts c where unit_id=u.id),'[]'),
 'payments',coalesce((select jsonb_agg(to_jsonb(p) order by id) from public.payments p where unit_id=u.id),'[]'),
 'receivables',coalesce((select jsonb_agg(to_jsonb(r) order by id) from public.receivables r where unit_id=u.id),'[]'),
 'ledger',coalesce((select jsonb_agg(to_jsonb(l) order by id) from public.ledger_entries l where unit_id=u.id),'[]'),
 'allocations',coalesce((select jsonb_agg(to_jsonb(a) order by a.payment_id,a.receivable_id) from public.payment_receivable_allocations a join public.payments p on p.id=a.payment_id where p.unit_id=u.id),'[]'),
 'flags',coalesce((select jsonb_agg(to_jsonb(f) order by business_type) from public.unit_business_flags f where unit_id=u.id),'[]'),
 'cleaning',coalesce((select jsonb_agg(to_jsonb(c) order by id) from public.cleaning_tasks c where unit_id=u.id),'[]')) into state
 from public.units u where id=p_unit_id;
 return jsonb_build_object('token',md5(state::text),'state',state);
end $$;
create function public.correct_rental_record_rpc(p_unit_id uuid,p_input jsonb,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare
 actor uuid:=auth.uid(); prior private.rental_correction_requests%rowtype; op text:=p_input->>'kind';
 u public.units%rowtype;c public.lease_contracts%rowtype;s public.daily_bookings%rowtype;t public.daily_bookings%rowtype;
 before_state jsonb;result jsonb;amount_in numeric;effective_day date;note text;pay_out uuid;pay_in uuid;
 old_paid numeric;new_paid numeric;next_status public.unit_status;
begin
 if private.rental_correction_allowed(p_unit_id) is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
 if p_request_id is null or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>10000
  or op is null or op not in('booking_credit_transfer','release_lease_occupancy')
  or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or length(btrim(coalesce(p_input->>'reason',''))) not between 10 and 2000
  or p_input->>'inputSource' is distinct from 'natural_language' then raise exception 'invalidRentalCorrection'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rental-correction:'||p_request_id,0));
 select * into prior from private.rental_correction_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.unit_id<>p_unit_id or prior.input is distinct from p_input then raise exception 'requestIdConflict'; end if;
  return prior.result||jsonb_build_object('idempotent',true);
 end if;
 if exists(select from public.payments where request_id=p_request_id) or exists(select from private.finance_operation_requests where request_id=p_request_id)
 then raise exception 'requestIdConflict'; end if;
 select * into strict u from public.units where id=p_unit_id for update;
 perform 1 from public.daily_bookings where unit_id=u.id order by id for update;
 perform 1 from public.lease_contracts where unit_id=u.id order by id for update;
 perform 1 from public.payments where unit_id=u.id order by id for update;
 perform 1 from public.receivables where unit_id=u.id order by id for update;
 perform 1 from public.ledger_entries where unit_id=u.id order by id for update;
 perform 1 from public.payment_receivable_allocations a where payment_id in(select id from public.payments where unit_id=u.id) order by payment_id,receivable_id for update;
 perform 1 from public.unit_business_flags where unit_id=u.id order by business_type for update;
 perform 1 from public.cleaning_tasks where unit_id=u.id order by id for update;
 before_state:=public.rental_correction_review_rpc(u.id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then raise exception 'rentalCorrectionSnapshotChanged'; end if;
 note:=btrim(p_input->>'reason')||'；请求号：'||p_request_id;
 if op='booking_credit_transfer' then
  if public.can_execute_operator_action('apply_booking_credit','L3') is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
  if exists(select from jsonb_object_keys(p_input) k where k not in('kind','expectedToken','reason','inputSource','sourceBookingId','targetBookingId','amountXof','effectiveDate','creditPurposeConfirmed'))
   or jsonb_typeof(p_input->'amountXof') is distinct from 'number' or p_input->'creditPurposeConfirmed' is distinct from 'true'::jsonb
   or coalesce(p_input->>'effectiveDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'invalidRentalCorrection'; end if;
  amount_in:=(p_input->>'amountXof')::numeric;effective_day:=(p_input->>'effectiveDate')::date;
  if amount_in<=0 or amount_in>999999999999 or trunc(amount_in)<>amount_in or not isfinite(effective_day)
   or to_char(effective_day,'YYYY-MM-DD')<>p_input->>'effectiveDate' or effective_day>(now() at time zone 'Africa/Abidjan')::date then raise exception 'invalidRentalCorrection'; end if;
  select * into s from public.daily_bookings where id=(p_input->>'sourceBookingId')::uuid and unit_id=u.id;
  if not found then raise exception 'rentalCreditSourceUnavailable'; end if;
  select * into t from public.daily_bookings where id=(p_input->>'targetBookingId')::uuid and unit_id=u.id;
  if not found or s.id=t.id or s.customer_id<>t.customer_id or s.status<>'checked_out' or t.status not in('checked_in','checked_out')
   or s.final_amount_xof is null or t.final_amount_xof is null then raise exception 'rentalCreditTargetUnavailable'; end if;
  select coalesce(sum(amount),0) into old_paid from public.payments where source_type='daily_booking' and source_id=s.id;
  select coalesce(sum(amount),0) into new_paid from public.payments where source_type='daily_booking' and source_id=t.id;
  if old_paid<>s.prepaid_amount_xof or new_paid<>t.prepaid_amount_xof or old_paid-s.final_amount_xof<amount_in
   or exists(select from public.payments where source_id in(s.id,t.id) and (currency<>'XOF' or exchange_rate_to_xof<>1))
   or (select count(*) from public.receivables where source_type='daily_booking' and source_id=s.id and status<>'cancelled')<>1
   or (select count(*) from public.receivables where source_type='daily_booking' and source_id=t.id and status<>'cancelled')<>1
   or exists(select from public.receivables where source_type='daily_booking' and source_id in(s.id,t.id) and status<>'cancelled'
    and (currency<>'XOF' or amount_xof<>case when source_id=s.id then s.final_amount_xof else t.final_amount_xof end
     or paid_amount_xof<>least(amount_xof,case when source_id=s.id then old_paid else new_paid end)))
  then raise exception 'rentalCreditBalanceChanged'; end if;
  pay_out:=md5(p_request_id||':out')::uuid;pay_in:=md5(p_request_id||':in')::uuid;
  insert into public.payments(id,customer_id,unit_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method,request_id,request_kind,notes)
  values(pay_out,s.customer_id,u.id,'daily_booking',s.id,effective_day,-amount_in,'XOF',1,'offset',p_request_id,'daily_credit_transfer',note||'；非现金余额转出至'||t.id),
        (pay_in,t.customer_id,u.id,'daily_booking',t.id,effective_day,amount_in,'XOF',1,'offset',pay_in,'daily_credit_transfer',note||'；非现金余额转入自'||s.id);
  insert into public.ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof,currency,description)
  values(u.building_id,u.id,pay_out,effective_day,'expense','daily_credit_transfer',amount_in,'XOF',note||'；非现金转出，不是退款'),
        (u.building_id,u.id,pay_in,effective_day,'income','daily_credit_transfer',amount_in,'XOF',note||'；非现金转入，不是新收款');
  update public.daily_bookings set prepaid_amount_xof=old_paid-amount_in,notes=concat_ws(E'\n',nullif(notes,''),note||'；余额转出'||amount_in||'，原现金收款保留。'),updated_at=clock_timestamp() where id=s.id;
  update public.daily_bookings set prepaid_amount_xof=new_paid+amount_in,billing_status=case when status='checked_out' then case when new_paid+amount_in>=final_amount_xof then 'settled' else 'need_top_up' end else case when new_paid+amount_in>=final_amount_xof then 'prepaid' else 'partially_paid' end end,
   notes=concat_ws(E'\n',nullif(notes,''),note||'；转入余额'||amount_in||'；另收现金保留，超出房费继续留存。'),updated_at=clock_timestamp() where id=t.id;
  update public.receivables set paid_amount_xof=least(amount_xof,new_paid+amount_in),
   status=case when new_paid+amount_in>=amount_xof then 'paid' else 'partial' end,updated_at=clock_timestamp()
   where source_type='daily_booking' and source_id=t.id and status<>'cancelled' and paid_amount_xof<>least(amount_xof,new_paid+amount_in);
  result:=jsonb_build_object('sourceBookingId',s.id,'targetBookingId',t.id,'transferredXof',amount_in,'cashAddedXof',0,'refundXof',0,
   'sourcePaidXof',old_paid-amount_in,'targetPaidXof',new_paid+amount_in,'targetAvailableCreditXof',greatest(0,new_paid+amount_in-t.final_amount_xof),'offsetPaymentIds',jsonb_build_array(pay_out,pay_in));
 else
  if public.can_execute_operator_action('start_lease_move_out','L2') is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
  if exists(select from jsonb_object_keys(p_input) k where k not in('kind','expectedToken','reason','inputSource','contractId','vacancyConfirmed','settlementDeferred','depositDisposition','actualEndDate'))
   or p_input->'vacancyConfirmed' is distinct from 'true'::jsonb or p_input->'settlementDeferred' is distinct from 'true'::jsonb
   or p_input->>'depositDisposition' is distinct from 'return_pending'
   or (p_input ? 'actualEndDate' and p_input->'actualEndDate'<>'null'::jsonb) then raise exception 'invalidRentalCorrection'; end if;
  select * into c from public.lease_contracts where id=(p_input->>'contractId')::uuid and unit_id=u.id;
  if not found or c.status<>'active' or c.actual_end_date is not null
   or exists(select from public.daily_bookings where unit_id=u.id and status='checked_in')
   or exists(select from public.lease_contracts where unit_id=u.id and status='active' and id<>c.id)
   or u.construction_status<>'operational' or u.occupancy_verified is not true or u.operational_condition<>'normal'
  then raise exception 'rentalReleaseRequiresReview'; end if;
  -- Vacancy is confirmed, but its historical date and money settlement are not.
  -- Preserve every bill/deposit/payment and the unknown actual end date.
  update public.lease_contracts set status='terminated',source_reference=concat_ws(E'\n',nullif(source_reference,''),
   '【空房已确认，结算暂缓】'||note||'；实际退租日未提供，actual_end_date保持未知；押金按应退保留，未登记实际退款；原应收及收款不变。'),updated_at=clock_timestamp() where id=c.id;
  next_status:=case when u.status='sold' or exists(select from public.sale_contracts where unit_id=u.id and status='active') then 'sold'::public.unit_status
   when exists(select from public.cleaning_tasks where unit_id=u.id and not is_completed) then 'cleaning_pending'::public.unit_status else 'available'::public.unit_status end;
  update public.units set status=next_status,updated_at=clock_timestamp() where id=u.id;
  result:=jsonb_build_object('contractId',c.id,'unitStatus',next_status,'actualEndDate',null,'settlementDeferred',true,'depositDisposition','return_pending','cashAddedXof',0,'refundXof',0);
 end if;
 result:=result||jsonb_build_object('status','completed','requestId',p_request_id,'actorId',actor,'kind',op,'unitId',u.id,'idempotent',false);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),op,'unit',u.id,before_state,public.rental_correction_review_rpc(u.id),jsonb_build_object('request_id',p_request_id,'input',p_input,'result',result));
 insert into private.rental_correction_requests values(p_request_id,actor,u.id,p_input,result,clock_timestamp());
 return result;
end $$;
create function public.rental_correction_status_rpc(p_request_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare prior private.rental_correction_requests%rowtype;
begin
 if auth.uid() is null or public.has_app_role('admin') is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
 select * into prior from private.rental_correction_requests where request_id=p_request_id;
 if not found then return jsonb_build_object('status','not_found','requestId',p_request_id); end if;
 if prior.actor_id<>auth.uid() or private.rental_correction_allowed(prior.unit_id) is not true then raise exception 'rentalCorrectionDenied' using errcode='42501'; end if;
 return prior.result||jsonb_build_object('input',prior.input,'current',public.rental_correction_review_rpc(prior.unit_id));
end $$;
revoke all on function public.rental_correction_review_rpc(uuid),public.correct_rental_record_rpc(uuid,jsonb,uuid),public.rental_correction_status_rpc(uuid) from public,anon,service_role;
grant execute on function public.rental_correction_review_rpc(uuid),public.correct_rental_record_rpc(uuid,jsonb,uuid),public.rental_correction_status_rpc(uuid) to authenticated;
commit;
