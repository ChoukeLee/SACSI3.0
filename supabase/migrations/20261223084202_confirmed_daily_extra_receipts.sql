begin;
-- Extra cash is held for the customer; it is not a second room charge.
-- Private request storage makes this distinct from normal outstanding-only collection.
create table private.daily_unallocated_receipt_requests (
 request_id uuid primary key, actor_id uuid not null references auth.users(id),
 booking_id uuid not null references public.daily_bookings(id),
 input jsonb not null, result jsonb not null, created_at timestamptz not null default clock_timestamp()
);
alter table private.daily_unallocated_receipt_requests enable row level security;
revoke all on private.daily_unallocated_receipt_requests from public,anon,authenticated,service_role;

create function private.daily_unallocated_allowed(p_booking uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (auth.jwt()->>'role')='authenticated'
 and coalesce(public.has_app_role('admin'),false)
 and coalesce(public.can_execute_operator_action('record_daily_payment','L2'),false)
 and coalesce(public.can_execute_operator_action('apply_booking_credit','L3'),false)
 and exists(select 1 from public.daily_bookings d join public.units u on u.id=d.unit_id
  join public.buildings b on b.id=u.building_id join public.projects p on p.id=b.project_id
  where d.id=p_booking and p.code='SACSI' and public.can_access_unit(u.id) and public.can_access_project(p.id));
$$;
revoke all on function private.daily_unallocated_allowed(uuid) from public,anon,authenticated,service_role;

create function public.daily_unallocated_receipt_review_rpc(p_booking_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare state jsonb;
begin
 if not coalesce(private.daily_unallocated_allowed(p_booking_id),false) then
  raise exception 'dailyUnallocatedDenied' using errcode='42501'; end if;
 select jsonb_build_object('booking',to_jsonb(d),'unit',to_jsonb(u),
  'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.source_id=d.id),'[]'),
  'receivables',coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from public.receivables r where r.source_id=d.id),'[]'),
  'ledger',coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from public.ledger_entries l join public.payments p on p.id=l.payment_id where p.source_id=d.id),'[]'))
 into state from public.daily_bookings d join public.units u on u.id=d.unit_id where d.id=p_booking_id;
 return jsonb_build_object('token',md5(state::text),'state',state);
end; $$;

create function public.record_daily_unallocated_receipt_rpc(p_booking_id uuid,p_input jsonb,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare
 actor uuid:=auth.uid(); prior private.daily_unallocated_receipt_requests%rowtype;
 b public.daily_bookings%rowtype; u public.units%rowtype; before_state jsonb; result jsonb;
 amount_in numeric; cash_day date; pid uuid; lid uuid; note text; paid numeric;
begin
 if not coalesce(private.daily_unallocated_allowed(p_booking_id),false) then
  raise exception 'dailyUnallocatedDenied' using errcode='42501'; end if;
 if p_request_id is null or p_input is null or jsonb_typeof(p_input)<>'object' or octet_length(p_input::text)>10000
  or exists(select 1 from jsonb_object_keys(p_input) k where k not in
   ('expectedToken','amountXof','paymentDate','paymentMethod','externalReceiptNo','reason','inputSource','additionalReceiptConfirmed'))
  or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or jsonb_typeof(p_input->'amountXof') is distinct from 'number'
  or coalesce(p_input->>'paymentDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  or coalesce(p_input->>'paymentMethod','') not in ('cash','check','bank_transfer','other')
  or p_input->'additionalReceiptConfirmed' is distinct from 'true'::jsonb
  or coalesce(p_input->>'inputSource','') not in ('natural_language','excel_screenshot')
  or length(btrim(coalesce(p_input->>'reason',''))) not between 10 and 2000
  or length(btrim(coalesce(p_input->>'externalReceiptNo',''))) not between 1 and 100
 then raise exception 'invalidDailyUnallocatedReceipt'; end if;
 amount_in:=(p_input->>'amountXof')::numeric; cash_day:=(p_input->>'paymentDate')::date;
 if amount_in<=0 or amount_in>999999999999 or amount_in<>trunc(amount_in)
  or not isfinite(cash_day) or to_char(cash_day,'YYYY-MM-DD')<>p_input->>'paymentDate'
  or cash_day>(now() at time zone 'Africa/Abidjan')::date then raise exception 'invalidDailyUnallocatedReceipt'; end if;
 perform pg_advisory_xact_lock(hashtextextended('daily-unallocated:'||p_request_id,0));
 select * into prior from private.daily_unallocated_receipt_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.booking_id<>p_booking_id or prior.input is distinct from p_input then raise exception 'requestIdConflict'; end if;
  return prior.result||jsonb_build_object('idempotent',true);
 end if;
 if exists(select from public.payments where request_id=p_request_id)
  or exists(select from private.finance_operation_requests where request_id=p_request_id) then raise exception 'requestIdConflict'; end if;
 select * into strict b from public.daily_bookings where id=p_booking_id for update;
 select * into strict u from public.units where id=b.unit_id for update;
 perform 1 from public.payments where source_id=b.id order by id for update;
 perform 1 from public.receivables where source_id=b.id order by id for update;
 perform 1 from public.ledger_entries where payment_id in(select id from public.payments where source_id=b.id) order by id for update;
 before_state:=public.daily_unallocated_receipt_review_rpc(b.id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then raise exception 'dailyUnallocatedSnapshotChanged'; end if;
 select coalesce(sum(amount),0) into paid from public.payments where source_type='daily_booking' and source_id=b.id and currency='XOF' and exchange_rate_to_xof=1;
 if b.status<>'checked_out' or b.billing_status<>'settled' or b.final_amount_xof is null
  or b.prepaid_amount_xof<>paid or paid<b.final_amount_xof
  or exists(select from public.payments where source_id=b.id and (currency<>'XOF' or exchange_rate_to_xof<>1 or amount<0))
  or (select count(*) from public.receivables where source_type='daily_booking' and source_id=b.id and status<>'cancelled')<>1
  or exists(select from public.receivables where source_type='daily_booking' and source_id=b.id and status<>'cancelled'
    and (amount_xof<>b.final_amount_xof or paid_amount_xof<>amount_xof or status<>'paid'))
 then raise exception 'dailyUnallocatedSettlementRequiresReview'; end if;
 -- Global paper uniqueness is serialized across different bookings.
 perform pg_advisory_xact_lock(hashtextextended('external-receipt:'||btrim(p_input->>'externalReceiptNo'),0));
 if exists(select from public.payments where external_receipt_no=btrim(p_input->>'externalReceiptNo') or receipt_no=btrim(p_input->>'externalReceiptNo'))
  or exists(select from public.payments where source_id=b.id and payment_date=cash_day and amount=amount_in and reversal_of_payment_id is null)
 then raise exception 'dailyUnallocatedDuplicateReceipt'; end if;
 note:='【额外实收待分配】'||btrim(p_input->>'reason')||'；原房费及已结账单不变，作为客户留存余额，不记为新增房费。请求号：'||p_request_id;
 insert into public.payments(customer_id,unit_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,
  payment_method,external_receipt_no,request_id,request_kind,notes)
 values(coalesce(b.guest_customer_id,b.customer_id),b.unit_id,'daily_payment_pending',b.id,cash_day,amount_in,'XOF',1,
  p_input->>'paymentMethod',btrim(p_input->>'externalReceiptNo'),p_request_id,'daily_unallocated_receipt',note) returning id into pid;
 insert into public.ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof,currency,description)
 values(u.building_id,b.unit_id,pid,cash_day,'liability_in','daily_credit',amount_in,'XOF',note) returning id into lid;
 update public.daily_bookings set notes=concat_ws(E'\n',nullif(notes,''),note),updated_at=clock_timestamp() where id=b.id;
 if not exists(select from public.payments where id=pid and amount=amount_in and recorded_by=actor and source_type='daily_payment_pending' and source_id=b.id)
  or not exists(select from public.ledger_entries where id=lid and payment_id=pid and amount_xof=amount_in and direction='liability_in' and category='daily_credit')
 then raise exception 'dailyUnallocatedVerificationFailed'; end if;
 result:=jsonb_build_object('status','completed','requestId',p_request_id,'actorId',actor,'bookingId',b.id,
  'paymentId',pid,'ledgerId',lid,'amountXof',amount_in,'paymentDate',cash_day,
  'roomChargeXof',b.final_amount_xof,'roomPaymentsXof',paid,'cumulativeActualReceivedXof',paid+amount_in+
   coalesce((select sum(amount) from public.payments where source_id=b.id and source_type='daily_payment_pending' and id<>pid),0),
  'incomeAddedXof',0,'liabilityAddedXof',amount_in,'idempotent',false);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),'record_daily_unallocated_receipt','daily_booking',b.id,
  before_state,public.daily_unallocated_receipt_review_rpc(b.id),jsonb_build_object('request_id',p_request_id,'input',p_input,'result',result));
 insert into private.daily_unallocated_receipt_requests values(p_request_id,actor,b.id,p_input,result,clock_timestamp());
 return result;
end; $$;

create function public.daily_unallocated_receipt_status_rpc(p_request_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare prior private.daily_unallocated_receipt_requests%rowtype;
begin
 if auth.uid() is null or public.has_app_role('admin') is not true then raise exception 'dailyUnallocatedDenied' using errcode='42501'; end if;
 select * into prior from private.daily_unallocated_receipt_requests where request_id=p_request_id;
 if not found then return jsonb_build_object('status','not_found','requestId',p_request_id); end if;
 if prior.actor_id<>auth.uid() or private.daily_unallocated_allowed(prior.booking_id) is not true then raise exception 'dailyUnallocatedDenied' using errcode='42501'; end if;
 return prior.result||jsonb_build_object('input',prior.input,'current',public.daily_unallocated_receipt_review_rpc(prior.booking_id));
end; $$;
revoke all on function public.daily_unallocated_receipt_review_rpc(uuid),public.record_daily_unallocated_receipt_rpc(uuid,jsonb,uuid),
 public.daily_unallocated_receipt_status_rpc(uuid) from public,anon,service_role;
grant execute on function public.daily_unallocated_receipt_review_rpc(uuid),public.record_daily_unallocated_receipt_rpc(uuid,jsonb,uuid),
 public.daily_unallocated_receipt_status_rpc(uuid) to authenticated;
commit;
