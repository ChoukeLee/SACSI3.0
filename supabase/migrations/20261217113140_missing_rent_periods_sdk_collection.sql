begin;

-- Additive, independently disabled workflow. DDL creates no business records.
-- Existing one-month/full-payment behavior and direct fact-write guards remain.
create table private.missing_rent_periods_protocol (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false, version integer not null check(version=1)
);
insert into private.missing_rent_periods_protocol values(true,true,1);
alter table private.missing_rent_periods_protocol enable row level security;
revoke all on private.missing_rent_periods_protocol from public,anon,authenticated,service_role;
create table private.missing_rent_periods_requests (
 request_id uuid primary key, actor_id uuid not null references auth.users(id),
 contract_id uuid not null references public.lease_contracts(id),
 input jsonb not null, result jsonb not null, created_at timestamptz not null default clock_timestamp()
);
alter table private.missing_rent_periods_requests enable row level security;
revoke all on private.missing_rent_periods_requests from public,anon,authenticated,service_role;

create function private.missing_rent_periods_allowed() returns boolean
language sql stable security definer set search_path='' as $$
 select private.missing_rent_collection_allowed() and exists(
  select 1 from private.missing_rent_periods_protocol where singleton and enabled and version=1);
$$;
revoke all on function private.missing_rent_periods_allowed() from public,anon,authenticated,service_role;

create function public.missing_rent_periods_review_rpc(p_contract_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not private.missing_rent_periods_allowed() then
  raise exception 'missingRentPeriodsPermissionDenied' using errcode='42501'; end if;
 return public.missing_rent_collection_review_v2_rpc(p_contract_id)||jsonb_build_object('periodsProtocolVersion',1);
end; $$;

create function private.collect_missing_rent_periods(p_contract_id uuid,p_input jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare
 actor uuid:=auth.uid(); c public.lease_contracts%rowtype; u public.units%rowtype;
 prior private.missing_rent_periods_requests%rowtype; before_state jsonb;
 item jsonb; dt date; start_day date; end_day date; previous_end date;
 total numeric; paid numeric; sum_paid numeric:=0; billed numeric:=0;
 r_id uuid; allocations jsonb:='[]'::jsonb; bills jsonb:='[]'::jsonb;
 collection jsonb; result jsonb; source text; month_count integer;
begin
 if not private.missing_rent_periods_allowed() then
  raise exception 'missingRentPeriodsPermissionDenied' using errcode='42501'; end if;
 if p_request_id is null or p_contract_id is null or p_input is null or jsonb_typeof(p_input)<>'object'
  or octet_length(p_input::text)>20000
  or exists(select 1 from jsonb_object_keys(p_input) k where k not in
   ('expectedToken','periods','amountXof','paymentDate','paymentMethod','reason','inputSource','externalReceiptNo'))
  or jsonb_typeof(p_input->'expectedToken') is distinct from 'string'
  or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or jsonb_typeof(p_input->'periods') is distinct from 'array'
  or jsonb_typeof(p_input->'amountXof') is distinct from 'number'
  or jsonb_typeof(p_input->'paymentDate') is distinct from 'string'
  or coalesce(p_input->>'paymentDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  or jsonb_typeof(p_input->'reason') is distinct from 'string'
  or length(btrim(coalesce(p_input->>'reason',''))) not between 10 and 1000
  or coalesce(p_input->>'inputSource','') not in ('natural_language','excel_screenshot')
  or coalesce(p_input->>'paymentMethod','') not in ('cash','check','bank_transfer','other')
  or (p_input ? 'externalReceiptNo' and (jsonb_typeof(p_input->'externalReceiptNo') is distinct from 'string'
   or length(p_input->>'externalReceiptNo') not between 1 and 200)) then
  raise exception 'invalidMissingRentPeriods'; end if;
 month_count:=jsonb_array_length(p_input->'periods');
 if month_count not between 1 and 12 then raise exception 'invalidMissingRentPeriods'; end if;
 begin
  dt:=(p_input->>'paymentDate')::date; total:=(p_input->>'amountXof')::numeric;
  if not isfinite(dt) or to_char(dt,'YYYY-MM-DD')<>p_input->>'paymentDate'
   or dt>(now() at time zone 'Africa/Abidjan')::date
   or total<=0 or total>999999999999 or trunc(total)<>total then
   raise exception 'invalidMissingRentPeriods'; end if;
 exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
  raise exception 'invalidMissingRentPeriods'; end;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 perform public.missing_rent_periods_review_rpc(p_contract_id);
 select * into prior from private.missing_rent_periods_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.contract_id<>p_contract_id or prior.input is distinct from p_input then
   raise exception 'requestIdConflict'; end if;
  return prior.result||jsonb_build_object('idempotent',true);
 end if;
 if exists(select 1 from private.missing_rent_collection_requests where request_id=p_request_id)
  or exists(select 1 from private.lease_collection_requests where request_id=p_request_id)
  or exists(select 1 from public.payments where request_id=p_request_id) then
  raise exception 'requestIdConflict'; end if;
 select * into c from public.lease_contracts where id=p_contract_id for update;
 if not found or not coalesce(public.can_access_unit(c.unit_id),false) then
  raise exception 'missingRentPeriodsPermissionDenied' using errcode='42501'; end if;
 perform 1 from public.payments where source_id=c.id order by id for update;
 perform 1 from public.receivables where source_type='lease_contract' and source_id=c.id order by due_date,id for update;
 before_state:=public.missing_rent_periods_review_rpc(c.id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then
  raise exception 'missingRentPeriodsSnapshotChanged'; end if;
 if c.status<>'active' or c.commencement_state<>'started' or c.actual_end_date is not null
  or c.rent_currency<>'XOF' or c.payment_cycle<>'monthly' or c.start_date is null
  or c.monthly_rent_xof<=0 or c.monthly_rent_xof>999999999999
  or trunc(c.monthly_rent_xof)<>c.monthly_rent_xof then
  raise exception 'missingRentPeriodsContractRequiresReview'; end if;
 select * into strict u from public.units where id=c.unit_id;
 source:=btrim(p_input->>'reason');
 for item in select value from jsonb_array_elements(p_input->'periods') loop
  if jsonb_typeof(item)<>'object' or exists(select 1 from jsonb_object_keys(item) k where k not in ('start','end','paidXof'))
   or jsonb_typeof(item->'start') is distinct from 'string'
   or jsonb_typeof(item->'end') is distinct from 'string'
   or coalesce(item->>'start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   or coalesce(item->>'end','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   or jsonb_typeof(item->'paidXof') is distinct from 'number' then
   raise exception 'invalidMissingRentPeriods'; end if;
  begin
   start_day:=(item->>'start')::date; end_day:=(item->>'end')::date; paid:=(item->>'paidXof')::numeric;
   if not isfinite(start_day) or not isfinite(end_day) or to_char(start_day,'YYYY-MM-DD')<>item->>'start'
    or to_char(end_day,'YYYY-MM-DD')<>item->>'end' or start_day<>date_trunc('month',start_day)::date
    or end_day<>(start_day+interval '1 month - 1 day')::date
    or start_day>(now() at time zone 'Africa/Abidjan')::date or start_day<c.start_date
    or (previous_end is not null and start_day<>previous_end+1)
    or paid<=0 or paid>c.monthly_rent_xof or trunc(paid)<>paid
    or (jsonb_array_length(bills)>0 and (bills->-1->>'paidXof')::numeric<>c.monthly_rent_xof) then
    raise exception 'invalidMissingRentPeriods'; end if;
  exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
   raise exception 'invalidMissingRentPeriods'; end;
  if c.expected_end_confirmed and (c.expected_end_date is null or end_day>c.expected_end_date) then
   raise exception 'missingRentPeriodsContractRequiresReview'; end if;
  if exists(select 1 from public.receivables r where r.source_type='lease_contract' and r.source_id=c.id and r.category='lease_rent'
   and ((r.due_date between start_day and end_day)
    or (r.service_period_start is not null and r.service_period_end is not null and r.service_period_start<=end_day and r.service_period_end>=start_day)
    or (r.service_period_start is null and r.service_period_end between start_day and end_day)
    or (r.service_period_end is null and r.service_period_start between start_day and end_day))) then
   raise exception 'missingRentPeriodsExistingBillRequiresReview'; end if;
  if exists(select 1 from public.payments p where p.source_id=c.id and p.source_type in ('lease_rent','lease_contract')
   and p.payment_date=dt and p.currency='XOF' and p.reversal_of_payment_id is null and p.amount in(total,paid)) then
   raise exception 'missingRentPeriodsExistingPaymentRequiresReview'; end if;
  insert into public.receivables(building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,
   amount_xof,paid_amount_xof,status,currency,service_period_start,service_period_end,service_period_source,service_period_confirmed_by,notes)
  values(u.building_id,c.unit_id,c.customer_id,'lease_contract',c.id,'lease_rent',u.unit_no||' 租金 '||start_day||'至'||end_day,
   start_day,c.monthly_rent_xof,0,'pending','XOF',start_day,end_day,source,actor,'缺失自然月账单及部分收款；请求号：'||p_request_id)
  returning id into r_id;
  bills:=bills||jsonb_build_array(jsonb_build_object('receivableId',r_id,'start',start_day,'end',end_day,'billedXof',c.monthly_rent_xof,'paidXof',paid));
  allocations:=allocations||jsonb_build_array(jsonb_build_object('receivableId',r_id,'amount',paid,'expectedOutstanding',c.monthly_rent_xof));
  sum_paid:=sum_paid+paid; billed:=billed+c.monthly_rent_xof; previous_end:=end_day;
 end loop;
 if sum_paid<>total then raise exception 'invalidMissingRentPeriodsTotal'; end if;
 collection:=public.lease_collection_rpc(jsonb_build_object('contractId',c.id,'paymentDate',dt,'currency','XOF',
  'amount',total,'paymentMethod',p_input->>'paymentMethod','notes',source,'allocations',allocations)
  ||case when p_input ? 'externalReceiptNo' then jsonb_build_object('externalReceiptNo',p_input->>'externalReceiptNo') else '{}'::jsonb end,p_request_id);
 if collection->>'success' is distinct from 'true' or (collection->>'totalAmount')::numeric is distinct from total
  or collection->>'paidThroughBefore' is distinct from collection->>'paidThroughAfter'
  or (select to_jsonb(lc) from public.lease_contracts lc where lc.id=c.id) is distinct from to_jsonb(c)
  or exists(select 1 from jsonb_array_elements(bills) b left join public.receivables r on r.id=(b->>'receivableId')::uuid
   where r.id is null or r.amount_xof<>(b->>'billedXof')::numeric or r.paid_amount_xof<>(b->>'paidXof')::numeric
    or r.status<>case when r.paid_amount_xof=r.amount_xof then 'paid' else 'partial' end) then
  raise exception 'missingRentPeriodsVerificationFailed'; end if;
 result:=jsonb_build_object('status','completed','requestId',p_request_id,'actorId',actor,'contractId',c.id,
  'periods',bills,'amountXof',total,'billedXof',billed,'outstandingXof',billed-total,'paymentDate',dt,
  'paymentMethod',p_input->>'paymentMethod','paidThroughDate',c.paid_through_date,'collection',collection,'idempotent',false);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),'collect_missing_rent_periods','lease_contract',c.id,before_state,result,
  jsonb_build_object('request_id',p_request_id,'input',p_input,'channel','operator_missing_rent_periods_v1','historical_coverage_unchanged',true));
 insert into private.missing_rent_periods_requests(request_id,actor_id,contract_id,input,result) values(p_request_id,actor,c.id,p_input,result);
 return result;
end; $$;
revoke all on function private.collect_missing_rent_periods(uuid,jsonb,uuid) from public,anon,authenticated,service_role;

create function public.collect_missing_rent_periods_rpc(p_contract_id uuid,p_input jsonb,p_request_id uuid) returns jsonb
language sql security definer set search_path='' as $$ select private.collect_missing_rent_periods($1,$2,$3); $$;
create function public.missing_rent_periods_status_rpc(p_request_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare prior private.missing_rent_periods_requests%rowtype; c public.lease_contracts%rowtype;
begin
 if not private.missing_rent_periods_allowed() then raise exception 'missingRentPeriodsPermissionDenied' using errcode='42501'; end if;
 select * into prior from private.missing_rent_periods_requests where request_id=p_request_id;
 if not found then return jsonb_build_object('status','not_found','requestId',p_request_id); end if;
 select * into c from public.lease_contracts where id=prior.contract_id;
 if prior.actor_id<>auth.uid() or not coalesce(public.can_access_unit(c.unit_id),false) then
  raise exception 'missingRentPeriodsPermissionDenied' using errcode='42501'; end if;
 return prior.result||jsonb_build_object('input',prior.input,'currentContract',to_jsonb(c),
  'currentReceivables',(select coalesce(jsonb_agg(to_jsonb(r) order by r.service_period_start),'[]'::jsonb) from public.receivables r
   where r.id in(select (b->>'receivableId')::uuid from jsonb_array_elements(prior.result->'periods') b)),
  'currentPayments',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from public.payments p
   where p.id in(select value::uuid from jsonb_array_elements_text(prior.result->'collection'->'paymentIds'))),
  'currentAllocations',(select coalesce(jsonb_agg(to_jsonb(a) order by a.payment_id,a.receivable_id),'[]'::jsonb)
   from public.payment_receivable_allocations a where a.payment_id in(select value::uuid from jsonb_array_elements_text(prior.result->'collection'->'paymentIds'))),
  'currentLedger',(select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb) from public.ledger_entries l
   where l.payment_id in(select value::uuid from jsonb_array_elements_text(prior.result->'collection'->'paymentIds'))));
end; $$;
revoke all on function public.missing_rent_periods_review_rpc(uuid),public.collect_missing_rent_periods_rpc(uuid,jsonb,uuid),
 public.missing_rent_periods_status_rpc(uuid) from public,anon,authenticated,service_role;
grant execute on function public.missing_rent_periods_review_rpc(uuid),public.collect_missing_rent_periods_rpc(uuid,jsonb,uuid),
 public.missing_rent_periods_status_rpc(uuid) to authenticated;
commit;
