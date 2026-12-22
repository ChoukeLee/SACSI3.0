begin;

-- Keep cash date (payments) distinct from posting date (unlinked ledger).
create index if not exists sacsi_cash_payment_day on public.payments(payment_date,id);
create index if not exists sacsi_cash_unlinked_day on public.ledger_entries(entry_date)
  where payment_id is null;

-- Single, read-only statement snapshot, under the caller's table policies.
-- Return only payment fields required for proof. No notes, credentials or customer details.
create function public.finance_actual_cash_evidence_rpc(
  p_project_id uuid, p_date_from date, p_date_to date,
  p_building_id uuid default null, p_summary boolean default false
) returns jsonb language plpgsql stable security invoker set search_path='' as $cash$
declare
  operations jsonb;
  result jsonb;
begin
  if auth.uid() is null or not coalesce(public.has_app_role('admin','boss','finance'),false)
    or not exists(select 1 from public.projects where id=p_project_id and code='SACSI'
      and is_active and public.can_access_project(id))
    or (p_building_id is not null and not exists(
      select 1 from public.buildings where id=p_building_id and project_id=p_project_id
        and public.can_access_building(id)))
  then raise exception 'ActualCashScopeUnavailable' using errcode='42501'; end if;
  if p_date_from is null or p_date_to is null or p_date_to<p_date_from
    or not isfinite(p_date_from) or not isfinite(p_date_to) or p_summary is null
  then raise exception 'ActualCashDateRangeInvalid' using errcode='22023'; end if;

  -- Preserve the exact same confirmation evidence as the asset directory.
  operations:=public.asset_operations_read_rpc(p_project_id);
  if (operations->>'projectId')::uuid is distinct from p_project_id
    or jsonb_typeof(operations->'assets') is distinct from 'array'
    or jsonb_typeof(operations->'entries') is distinct from 'array'
  then raise exception 'ActualCashOperationsUnavailable'; end if;

  with asset_entries as materialized (
    select e.id,e.asset_id,e.payment_id,e.ledger_entry_id,entry.doc
    from jsonb_array_elements(operations->'entries') entry(doc)
    join public.asset_operation_entries e on e.id=(entry.doc->>'id')::uuid
    join public.asset_operation_assets a on a.id=e.asset_id
    left join public.units u on u.id=a.unit_id
    where a.project_id=p_project_id and e.cash_date between p_date_from and p_date_to
      and (p_building_id is null or u.building_id=p_building_id)
  ), assets as (
    select asset.doc||jsonb_build_object('sourceKey',a.source_key) doc
    from jsonb_array_elements(operations->'assets') asset(doc)
    join public.asset_operation_assets a on a.id=(asset.doc->>'id')::uuid
    where a.project_id=p_project_id and a.id in (select asset_id from asset_entries)
  ), period_rows as materialized (
    select l.id,l.payment_id,l.unit_id,l.building_id,l.entry_date,l.direction,l.category,
      l.amount_xof,l.amount_native,l.currency,case when not p_summary then l.description end description,
      b.id effective_building_id,case when not p_summary then b.display_name end building_label,
      case when not p_summary then u.unit_no end unit_label,
      (l.unit_id is not null and u.building_id is distinct from b.id) inconsistent
    from public.ledger_entries l
    left join public.units u on u.id=l.unit_id
    join public.buildings b on b.id=coalesce(l.building_id,u.building_id) and b.project_id=p_project_id
    left join public.payments p on p.id=l.payment_id
    where (l.payment_id is null and l.entry_date between p_date_from and p_date_to)
      or (p.payment_date between p_date_from and p_date_to)
  ), groups as materialized (
    -- Scope *after* grouping so a multi-building receipt cannot become
    -- apparently complete by hiding another building's components.
    select payment_id,count(*) n,bool_or(inconsistent)
      or (p_building_id is not null and count(distinct effective_building_id)>1) ambiguous
    from period_rows where payment_id is not null group by payment_id
    having p_building_id is null or bool_or(effective_building_id=p_building_id)
  ), scoped as materialized (
    select r.* from period_rows r
    where (r.payment_id is null and (p_building_id is null or r.effective_building_id=p_building_id))
      or r.payment_id in (select payment_id from groups)
  ), selected as materialized (
    select payment_id id from groups where not ambiguous
    union
    select payment_id from asset_entries where payment_id is not null
      and payment_id not in (select payment_id from groups where ambiguous)
  ), originals as materialized (
    select o.id from selected s
    join public.payments ref on ref.id=s.id
    join public.payments o on o.id=ref.reversal_of_payment_id
    where ref.source_type='daily_booking' and ref.request_kind='daily_partial_refund'
      and o.source_type='daily_booking' and o.source_id=ref.source_id
      and o.unit_id is not distinct from ref.unit_id
      and not exists(select 1 from groups g where g.payment_id=o.id and g.ambiguous)
  ), evidence as materialized (
    select p.id,p.unit_id,p.source_type,p.source_id,p.payment_date,p.amount,p.currency,
      p.exchange_rate_to_xof,p.native_settlement,p.payment_method,p.reversal_of_payment_id,p.request_kind
    from public.payments p join (select id from selected union select id from originals) s on s.id=p.id
  ), reversed as materialized (
    select distinct c.reversal_of_payment_id id from public.payments c
    join evidence e on e.id=c.reversal_of_payment_id
    where (c.source_type='daily_booking' and c.request_kind='daily_partial_refund') is not true
  ), simple as materialized (
    -- Only the dashboard requests this compact path. Fold a strict subset of
    -- simple incoming XOF receipts. Splits, adjustments, native, asset-linked and
    -- unusual rows always go through the same proof model as the detailed view.
    select p.id,p.amount,l.category from scoped l
    join public.payments p on p.id=l.payment_id
    where p_summary and p.id not in (select payment_id from groups where n<>1 or ambiguous)
      and p.id not in (select id from originals) and p.amount>0 and p.amount<=90071992547409 and p.amount=trunc(p.amount)
      and p.currency='XOF' and p.exchange_rate_to_xof=1 and l.currency='XOF'
      and l.amount_native is null and l.amount_xof=p.amount and l.direction='income'
      and l.unit_id=p.unit_id and p.reversal_of_payment_id is null
      and (p.payment_method is null or p.payment_method in ('cash','check','bank_transfer','other'))
      and coalesce(p.request_kind,'') not like '%reversal%'
      and coalesce(p.request_kind,'') not in ('daily_refund','daily_partial_refund')
      and ((p.source_type='daily_booking' and l.category='daily_rental')
        or (p.source_type in ('lease_contract','lease_rent') and l.category='lease_rent')
        or (p.source_type in ('sale_contract','sale') and l.category='sale'))
      and p.id not in (select id from reversed)
      and p.id not in (select payment_id from asset_entries where payment_id is not null)
      and l.id not in (select ledger_entry_id from asset_entries where ledger_entry_id is not null)
  )
  select jsonb_build_object(
    'projectId',p_project_id,'buildingId',p_building_id,'dateFrom',p_date_from,'dateTo',p_date_to,
    'summary',p_summary,
    'income',coalesce((select sum(amount) from simple),0),
    'rentIncome',coalesce((select sum(amount) from simple where category='lease_rent'),0),
    'rentCount',(select count(*) from simple where category='lease_rent'),
    'ledger',coalesce((select jsonb_agg(to_jsonb(l)-'inconsistent' order by l.id) from scoped l
      where l.payment_id is null or l.payment_id not in (select id from simple)),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from evidence e
      where e.id not in (select id from simple)),'[]'),
    'reversedPaymentIds',coalesce((select jsonb_agg(id) from reversed),'[]'),
    'ambiguousPaymentIds',coalesce((select jsonb_agg(payment_id) from groups where ambiguous),'[]'),
    'operationLinks',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'payment_id',payment_id,'ledger_entry_id',ledger_entry_id)) from asset_entries),'[]'),
    'operations',jsonb_build_object('projectId',p_project_id,'canWrite',false,
      'assets',coalesce((select jsonb_agg(doc) from assets),'[]'),
      'entries',coalesce((select jsonb_agg(doc) from asset_entries),'[]'))
  ) into result;
  return result;
end $cash$;

revoke all on function public.finance_actual_cash_evidence_rpc(uuid,date,date,uuid,boolean)
  from public,anon,service_role;
grant execute on function public.finance_actual_cash_evidence_rpc(uuid,date,date,uuid,boolean)
  to authenticated;
commit;
