begin;
set local lock_timeout = '5s';

-- One stable snapshot. Only the original allowed roles and row-visible objects.
-- A missing link is never evidence of delinquency. Keep historical alerts open.
create function public.finance_reconciliation_page_rpc(p_offset integer) returns jsonb
language plpgsql stable security invoker set search_path='' as $review$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(public.has_app_role('admin','finance','boss'),false)
    then raise exception 'financePermissionDenied' using errcode='42501'; end if;
  if p_offset is null or p_offset<0 or p_offset%100<>0 then raise exception 'invalidOffset'; end if;
  with issues as (
    select 'sale_schedule_unlinked'::text code,s.id entity_id from public.sale_payment_schedule s
      where s.receivable_id is null and s.status<>'cancelled' and not exists(select 1 from public.sale_schedule_components x where x.schedule_id=s.id)
    union all
    select 'sale_component_mismatch',s.id from public.sale_payment_schedule s
      where exists(select 1 from public.sale_schedule_components x where x.schedule_id=s.id) and not coalesce(private.sale_components_valid(s.id),false)
    union all
    select 'sale_schedule_status_disagreement',s.id from public.sale_payment_schedule s
      where coalesce(private.sale_components_valid(s.id),false) and (s.status='paid') is distinct from private.sale_component_paid(s.id)
    union all
    select 'sale_link_mismatch',s.id from public.sale_payment_schedule s join public.receivables r on r.id=s.receivable_id
      where r.source_id<>s.sale_contract_id or r.due_date<>s.due_date or r.amount_xof<>s.amount_xof
    union all
    select 'sale_schedule_status_disagreement',s.id from public.sale_payment_schedule s join public.receivables r on r.id=s.receivable_id
      where (s.status='paid') is distinct from (r.status='paid') and s.status<>'cancelled'
    union all
    select 'allocation_amount_mismatch',a.payment_id from public.payment_receivable_allocations a
      join public.payments p on p.id=a.payment_id group by a.payment_id,p.amount,p.exchange_rate_to_xof
      having sum(a.amount_xof)<>round(p.amount*p.exchange_rate_to_xof,2)
    union all
    select 'duplicate_payment_ledger',l.payment_id from public.ledger_entries l
      where l.payment_id is not null group by l.payment_id having count(*)>1 and not private.cimac_any_customer_payment_proof(l.payment_id)
    union all
    select 'cimac_customer_collection_mismatch',p.id from public.payments p where p.source_type in ('cimac_customer_collection','cimac_customer_refund','cimac_customer_reversal')
      and not private.cimac_any_customer_payment_proof(p.id)
  ), page as (
    select * from issues order by code,entity_id limit 100 offset p_offset
  ), detail as (
    select i.code,i.entity_id,
      case when i.code='sale_schedule_unlinked' and s.id is not null then
        jsonb_build_object('type','sale','contract',c.contract_no,'date',s.due_date,'status',s.status,
          'amountXof',s.amount_xof,'installment',s.installment_no,
          'matches',(select count(*) from public.receivables r where r.source_type='sale_contract'
            and r.source_id=s.sale_contract_id and r.status<>'cancelled'
            and r.amount_xof=s.amount_xof and r.due_date=s.due_date),
          'unit',concat_ws(' · ',b.code,u.unit_no))
      when i.code='allocation_amount_mismatch' and p.id is not null then
        jsonb_build_object('type','payment','date',p.payment_date,'source',p.source_type,
          'unit',concat_ws(' · ',b.code,u.unit_no),'receipt',coalesce(nullif(p.external_receipt_no,''),p.receipt_no),
          'currency',p.currency,'amount',p.amount,'amountXof',case when p.currency='XOF' then p.amount end,
          'allocatedXof',a.allocated,'links',a.links,
          'ledgerMatches',(select count(*)=1 and bool_and(l.direction='income' and l.amount_xof=p.amount)
            from public.ledger_entries l where l.payment_id=p.id and p.currency='XOF'))
      else null end as evidence
    from page i
    left join public.sale_payment_schedule s on i.code='sale_schedule_unlinked' and i.entity_id=s.id
    left join public.sale_contracts c on c.id=s.sale_contract_id
    left join public.payments p on i.code='allocation_amount_mismatch' and i.entity_id=p.id
    left join public.units u on u.id=coalesce(c.unit_id,p.unit_id)
    left join public.buildings b on b.id=u.building_id
    left join lateral (
      select sum(x.amount_xof) allocated, jsonb_agg(jsonb_build_object('id',x.receivable_id,
        'date',r.due_date,'amountXof',x.amount_xof) order by r.due_date,x.receivable_id) links
      from public.payment_receivable_allocations x left join public.receivables r on r.id=x.receivable_id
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
create or replace function public.finance_reconciliation_rpc() returns jsonb
language sql stable security invoker set search_path='' as $$
  select public.finance_reconciliation_page_rpc(0)
$$;

-- All inputs to the quality review share the caller's RLS and a single statement
-- snapshot. The old per-source RPC remains available for individual checks.
create function public.sacsi_quality_snapshot_rpc() returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  if auth.uid() is null or not coalesce(public.has_app_role('admin'),false) then
    raise exception 'qualityPermissionDenied' using errcode='42501';
  end if;
  return (select jsonb_object_agg(k,public.database_quality_read_rpc(k))
    from unnest(array['findings','units','customers','dailyBookings','leaseContracts','saleContracts',
      'saleSchedules','receivables','payments','cleaningTasks','ledgerEntries','auditLogs']) as t(k));
end $$;
revoke all on function public.sacsi_quality_snapshot_rpc() from public,anon,service_role;
grant execute on function public.sacsi_quality_snapshot_rpc() to authenticated;
commit;
