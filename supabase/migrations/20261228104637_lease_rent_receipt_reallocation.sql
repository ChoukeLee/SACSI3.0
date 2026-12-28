begin;
-- Privileged only to update the protected allocation table and write an atomic
-- audit/request journal. Cash receipts, ledger and contract dates are immutable.
create function private.reallocate_lease_rent_receipts(p_unit_id uuid,p_input jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare
 actor uuid:=auth.uid(); prior private.rental_correction_requests%rowtype;
 c public.lease_contracts%rowtype; p public.payments%rowtype; r public.receivables%rowtype;
 before_state jsonb;after_state jsonb;result jsonb; move jsonb;
 payment_ids uuid[];bill_ids uuid[]; next_paid numeric; n integer;
begin
 if private.rental_correction_allowed(p_unit_id) is not true
  or public.can_execute_operator_action('correct_lease_payment','L3') is not true
 then raise exception 'rentReallocationDenied' using errcode='42501'; end if;
 if p_request_id is null or p_input is null or jsonb_typeof(p_input)<>'object'
  or octet_length(p_input::text)>16000
  or exists(select from jsonb_object_keys(p_input) k where k not in('kind','contractId','expectedToken','reason','inputSource','moves'))
  or p_input->>'kind' is distinct from 'lease_rent_receipt_reallocation'
  or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or length(btrim(coalesce(p_input->>'reason',''))) not between 1 and 1000
  or p_input->>'inputSource' not in('natural_language','excel_screenshot')
  or p_input->>'inputSource' is null or jsonb_typeof(p_input->'moves') is distinct from 'array'
 then raise exception 'invalidRentReallocation'; end if;
 n:=jsonb_array_length(p_input->'moves');
 if n<1 or n>10 then raise exception 'invalidRentReallocation'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into prior from private.rental_correction_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.unit_id<>p_unit_id or prior.input is distinct from p_input then raise exception 'requestIdConflict'; end if;
  return prior.result;
 end if;
 perform 1 from public.units where id=p_unit_id for update;
 select * into c from public.lease_contracts where id=(p_input->>'contractId')::uuid and unit_id=p_unit_id for update;
 if not found or c.status<>'active' or c.actual_end_date is not null or c.rent_currency<>'XOF' then raise exception 'rentReallocationUnavailable'; end if;
 perform 1 from public.payments where unit_id=p_unit_id order by id for update;
 perform 1 from public.receivables where unit_id=p_unit_id order by id for update;
 perform 1 from public.ledger_entries where unit_id=p_unit_id order by id for update;
 perform 1 from public.payment_receivable_allocations where payment_id in(select id from public.payments where unit_id=p_unit_id) order by payment_id,receivable_id for update;
 before_state:=public.rental_correction_review_rpc(p_unit_id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then raise exception 'rentReallocationSnapshotChanged'; end if;
 for move in select value from jsonb_array_elements(p_input->'moves') loop
  if jsonb_typeof(move)<>'object' or exists(select from jsonb_object_keys(move) k where k not in('paymentId','fromReceivableId','toReceivableId','amountXof'))
   or jsonb_typeof(move->'amountXof') is distinct from 'number'
   or (move->>'amountXof')::numeric<=0 or trunc((move->>'amountXof')::numeric)<>(move->>'amountXof')::numeric
   or move->>'fromReceivableId'=move->>'toReceivableId' then raise exception 'invalidRentReallocation'; end if;
  select * into p from public.payments where id=(move->>'paymentId')::uuid and source_id=c.id and unit_id=p_unit_id
   and customer_id=c.customer_id and source_type='lease_rent' and currency='XOF' and exchange_rate_to_xof=1
   and amount=(move->>'amountXof')::numeric and reversal_of_payment_id is null;
  if not found or exists(select from public.payments where reversal_of_payment_id=p.id)
   or (select count(*) from public.payment_receivable_allocations where payment_id=p.id)<>1
   or not exists(select from public.payment_receivable_allocations where payment_id=p.id and receivable_id=(move->>'fromReceivableId')::uuid and amount_xof=p.amount)
  then raise exception 'rentReallocationUnavailable'; end if;
  payment_ids:=array_append(payment_ids,p.id);
  bill_ids:=array_append(array_append(bill_ids,(move->>'fromReceivableId')::uuid),(move->>'toReceivableId')::uuid);
 end loop;
 if (select count(distinct x) from unnest(payment_ids) x)<>n then raise exception 'invalidRentReallocation'; end if;
 for r in select * from public.receivables where id=any(bill_ids) loop
  if r.source_type<>'lease_contract' or r.source_id<>c.id or r.unit_id<>p_unit_id or r.customer_id<>c.customer_id
   or r.category<>'lease_rent' or r.currency<>'XOF' or r.management_status<>'managed' or r.status='cancelled'
   or r.service_period_start is null or r.service_period_end is null
   or r.paid_amount_xof<>(select coalesce(sum(amount_xof),0) from public.payment_receivable_allocations where receivable_id=r.id)
  then raise exception 'rentReallocationUnavailable'; end if;
 end loop;
 if (select count(*) from public.receivables where id=any(bill_ids))<>(select count(distinct x) from unnest(bill_ids) x) then raise exception 'rentReallocationUnavailable'; end if;
 for r in select * from public.receivables where id=any(bill_ids) loop
  select r.paid_amount_xof
   -coalesce(sum((value->>'amountXof')::numeric) filter(where (value->>'fromReceivableId')::uuid=r.id),0)
   +coalesce(sum((value->>'amountXof')::numeric) filter(where (value->>'toReceivableId')::uuid=r.id),0)
   into next_paid from jsonb_array_elements(p_input->'moves');
  if next_paid<0 or next_paid>r.amount_xof then raise exception 'rentReallocationOverpayment'; end if;
 end loop;
 for move in select value from jsonb_array_elements(p_input->'moves') loop
  update public.payment_receivable_allocations set receivable_id=(move->>'toReceivableId')::uuid,
   actor_id=actor,request_id=p_request_id,created_at=clock_timestamp()
  where payment_id=(move->>'paymentId')::uuid and receivable_id=(move->>'fromReceivableId')::uuid;
  if not found then raise exception 'rentReallocationSnapshotChanged'; end if;
 end loop;
 for r in select * from public.receivables where id=any(bill_ids) loop
  select coalesce(sum(amount_xof),0) into next_paid from public.payment_receivable_allocations where receivable_id=r.id;
  update public.receivables set paid_amount_xof=next_paid,
   status=case when next_paid=amount_xof then 'paid'::text when next_paid>0 then 'partial'::text
    when due_date<(now() at time zone 'Africa/Abidjan')::date then 'overdue'::text else 'pending'::text end,
   updated_at=clock_timestamp() where id=r.id;
 end loop;
 after_state:=public.rental_correction_review_rpc(p_unit_id);
 if before_state->'state'->'payments' is distinct from after_state->'state'->'payments'
  or before_state->'state'->'ledger' is distinct from after_state->'state'->'ledger'
  or before_state->'state'->'leases' is distinct from after_state->'state'->'leases'
  or before_state->'state'->'unit' is distinct from after_state->'state'->'unit' then raise exception 'rentReallocationCashInvariant'; end if;
 result:=jsonb_build_object('status','completed','requestId',p_request_id,'unitId',p_unit_id,'contractId',c.id,'moves',p_input->'moves','cashUnchanged',true);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),'reallocate_lease_rent_receipts','lease_contract',c.id,
  before_state,after_state,jsonb_build_object('request_id',p_request_id,'reason',p_input->>'reason','input_source',p_input->>'inputSource','moves',p_input->'moves','cash_unchanged',true,'channel','sacsi_web'));
 insert into private.rental_correction_requests(request_id,actor_id,unit_id,input,result) values(p_request_id,actor,p_unit_id,p_input,result);
 return result;
end $$;
create function public.reallocate_lease_rent_receipts_rpc(p_unit_id uuid,p_input jsonb,p_request_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
 select private.reallocate_lease_rent_receipts($1,$2,$3);
$$;
revoke all on function public.reallocate_lease_rent_receipts_rpc(uuid,jsonb,uuid),private.reallocate_lease_rent_receipts(uuid,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.reallocate_lease_rent_receipts_rpc(uuid,jsonb,uuid),private.reallocate_lease_rent_receipts(uuid,jsonb,uuid) to authenticated;
commit;
