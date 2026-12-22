begin;
set local lock_timeout='5s';

-- Read under the caller's unchanged policies. Scope each repeated table once.
-- Proof helpers are intentionally separated from the scan: only schedules with
-- a visible component and payments with duplicate ledger rows need those checks.
create or replace function public.finance_reconciliation_page_rpc(p_offset integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $review$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(public.has_app_role('admin','finance','boss'),false)
    then raise exception 'financePermissionDenied' using errcode='42501'; end if;
  if p_offset is null or p_offset<0 or p_offset%100<>0 then raise exception 'invalidOffset'; end if;
  with schedules as materialized (
    select id,receivable_id,sale_contract_id,status,due_date,amount_xof,installment_no
    from public.sale_payment_schedule
  ), component_checks as materialized (
    select x.schedule_id,coalesce(private.sale_components_valid(x.schedule_id),false) valid
    from (select distinct schedule_id from public.sale_schedule_components) x
  ), bills as materialized (
    select id,source_type,source_id,due_date,status,amount_xof from public.receivables
  ), receipts as materialized (
    select id,unit_id,amount,exchange_rate_to_xof,currency,payment_date,source_type,external_receipt_no,receipt_no
    from public.payments
  ), splits as materialized (
    select payment_id,receivable_id,amount_xof from public.payment_receivable_allocations
  ), journal as materialized (
    select payment_id,direction,amount_xof from public.ledger_entries where payment_id is not null
  ), duplicates as materialized (
    select payment_id from journal group by payment_id having count(*)>1
  ), issues as (
    select 'sale_schedule_unlinked'::text code,s.id entity_id from schedules s
      where s.receivable_id is null and s.status<>'cancelled' and not exists(select 1 from component_checks x where x.schedule_id=s.id)
    union all
    select 'sale_component_mismatch',s.id from schedules s
      join component_checks x on x.schedule_id=s.id where not x.valid
    union all
    select 'sale_schedule_status_disagreement',s.id from schedules s
      join component_checks x on x.schedule_id=s.id
      where case when x.valid then (s.status='paid') is distinct from private.sale_component_paid(s.id) else false end
    union all
    select 'sale_link_mismatch',s.id from schedules s join bills r on r.id=s.receivable_id
      where r.source_id<>s.sale_contract_id or r.due_date<>s.due_date or r.amount_xof<>s.amount_xof
    union all
    select 'sale_schedule_status_disagreement',s.id from schedules s join bills r on r.id=s.receivable_id
      where (s.status='paid') is distinct from (r.status='paid') and s.status<>'cancelled'
    union all
    select 'allocation_amount_mismatch',a.payment_id from splits a
      join receipts p on p.id=a.payment_id group by a.payment_id,p.amount,p.exchange_rate_to_xof
      having sum(a.amount_xof)<>round(p.amount*p.exchange_rate_to_xof,2)
    union all
    select 'duplicate_payment_ledger',l.payment_id from duplicates l
      where not private.cimac_any_customer_payment_proof(l.payment_id)
    union all
    select 'cimac_customer_collection_mismatch',p.id from receipts p where p.source_type in ('cimac_customer_collection','cimac_customer_refund','cimac_customer_reversal')
      and not private.cimac_any_customer_payment_proof(p.id)
  ), page as (
    select * from issues order by code,entity_id limit 100 offset p_offset
  ), detail as (
    select i.code,i.entity_id,
      case when i.code='sale_schedule_unlinked' and s.id is not null then
        jsonb_build_object('type','sale','contract',c.contract_no,'date',s.due_date,'status',s.status,
          'amountXof',s.amount_xof,'installment',s.installment_no,
          'matches',(select count(*) from bills r where r.source_type='sale_contract'
            and r.source_id=s.sale_contract_id and r.status<>'cancelled'
            and r.amount_xof=s.amount_xof and r.due_date=s.due_date),
          'unit',concat_ws(' · ',b.code,u.unit_no))
      when i.code='allocation_amount_mismatch' and p.id is not null then
        jsonb_build_object('type','payment','date',p.payment_date,'source',p.source_type,
          'unit',concat_ws(' · ',b.code,u.unit_no),'receipt',coalesce(nullif(p.external_receipt_no,''),p.receipt_no),
          'currency',p.currency,'amount',p.amount,'amountXof',case when p.currency='XOF' then p.amount end,
          'allocatedXof',a.allocated,'links',a.links,
          'ledgerMatches',(select count(*)=1 and bool_and(l.direction='income' and l.amount_xof=p.amount)
            from journal l where l.payment_id=p.id and p.currency='XOF'))
      else null end as evidence
    from page i
    left join schedules s on i.code='sale_schedule_unlinked' and i.entity_id=s.id
    left join public.sale_contracts c on c.id=s.sale_contract_id
    left join receipts p on i.code='allocation_amount_mismatch' and i.entity_id=p.id
    left join public.units u on u.id=coalesce(c.unit_id,p.unit_id)
    left join public.buildings b on b.id=u.building_id
    left join lateral (
      select sum(x.amount_xof) allocated, jsonb_agg(jsonb_build_object('id',x.receivable_id,
        'date',r.due_date,'amountXof',x.amount_xof) order by r.due_date,x.receivable_id) links
      from splits x left join bills r on r.id=x.receivable_id
      where x.payment_id=p.id
    ) a on true
  )
  select jsonb_build_object('count',(select count(*) from issues),'offset',p_offset,
    'issues',coalesce(jsonb_agg(to_jsonb(d) order by code,entity_id),'[]'::jsonb)) into result from detail d;
  return result;
end;
$review$;
revoke all on function public.finance_reconciliation_page_rpc(integer) from public,anon,service_role;
grant execute on function public.finance_reconciliation_page_rpc(integer) to authenticated;
commit;
