begin;
set local lock_timeout = '4s';
set local timezone = 'UTC';

-- Freeze the two previously accepted workbook versions at the cutover.
-- This is a provenance index, not a user confirmation or an accounting entry.
-- Snapshot time must never be presented as the original review date.
create table private.asset_import_evidence (
  project_id uuid not null references public.projects(id),
  entity_kind text not null check (entity_kind in ('asset','entry')),
  entity_id uuid not null,
  basis text not null,
  source_ref text not null,
  evidence_digest bytea not null,
  captured_at timestamptz not null default transaction_timestamp(),
  primary key (project_id,entity_kind,entity_id)
);
alter table private.asset_import_evidence enable row level security;
revoke all on private.asset_import_evidence from public,anon,authenticated,service_role;
grant select on private.asset_import_evidence to authenticated;
create policy asset_import_evidence_read on private.asset_import_evidence for select to authenticated
  using ((select auth.uid()) is not null and (select public.has_app_role('admin','boss','finance'))
    and public.can_access_project(project_id));

-- Asset identity is independent of later rent revisions and occupant changes.
-- Cash facts are pinned in full. A replacement row or edited amount cannot
-- inherit workbook confirmation by copying an old source string.
with workbooks(basis,prefix) as (values
  ('sacsi-inventory-v1','sha256:8e3b00f2bf83047118f3614e99cdb58b3d2d09538dcb3c602421153443e03164|file:出租公寓及仓库明细.xlsx|sheet:'),
  ('sacsi-cutoff-v1','sha256:e3ed7762344e6e731633bd753702308c51c6a4d24559ee520065ab947d9b16c6|file:公寓、仓库租金截止日期等.xlsx|sheet:')
), candidates as (
  select a.project_id,'asset' as kind,a.id,s.ref,s.position,
    sha256(convert_to(jsonb_build_array(a.id,a.project_id,a.unit_id,a.source_key,a.source_fingerprint,
      a.code,a.name,a.asset_group,a.source_refs,a.created_at)::text,'UTF8')) as digest
  from public.asset_operation_assets a
  cross join lateral jsonb_array_elements_text(a.source_refs) with ordinality s(ref,position)
  where a.verification='pending' and a.created_at<=transaction_timestamp()
  union all
  select a.project_id,'entry',e.id,e.source_ref,1,sha256(convert_to(to_jsonb(e)::text,'UTF8'))
  from public.asset_operation_entries e join public.asset_operation_assets a on a.id=e.asset_id
  where e.verification='pending' and e.voided_at is null and e.created_at<=transaction_timestamp()
)
insert into private.asset_import_evidence(project_id,entity_kind,entity_id,basis,source_ref,evidence_digest)
select distinct on (c.project_id,c.kind,c.id) c.project_id,c.kind,c.id,w.basis,c.ref,c.digest
from candidates c join workbooks w on starts_with(c.ref,w.prefix) and length(c.ref)>length(w.prefix)
join public.projects p on p.id=c.project_id and p.code='SACSI'
order by c.project_id,c.kind,c.id,c.position;

-- All readers get the same effective verification. Native flags remain
-- available for manual review, future receipts and owner settlement checks.
create or replace function public.asset_operations_read_rpc(p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
begin
  if auth.uid() is null or not coalesce(public.has_app_role('admin','boss','finance'),false) then
    raise exception 'assetOperationPermissionDenied' using errcode='42501'; end if;
  if p_project_id is null or not coalesce(public.can_access_project(p_project_id),false) then
    raise exception 'assetOperationAccessDenied' using errcode='42501'; end if;
  return jsonb_build_object('projectId',p_project_id,
    'assets',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'projectId',a.project_id,'unitId',a.unit_id,
      'code',a.code,'name',a.name,'group',a.asset_group,'sourceRefs',a.source_refs,
      'verification',case when i.basis is null then a.verification else 'verified' end,
      'sourceVerification',a.verification,'confirmationBasis',i.basis,
      'verifiedBy',a.verified_by,'verifiedAt',a.verified_at,
      'monthlyRentNative',a.monthly_rent_native,'rentCurrency',a.rent_currency,'costCoverageThrough',null,
      'updatedAt',a.updated_at) order by a.asset_group,a.code,a.id)
      from public.asset_operation_assets a left join private.asset_import_evidence i
        on i.project_id=a.project_id and i.entity_kind='asset' and i.entity_id=a.id and a.verification='pending'
        and i.evidence_digest=sha256(convert_to(jsonb_build_array(a.id,a.project_id,a.unit_id,a.source_key,a.source_fingerprint,
          a.code,a.name,a.asset_group,a.source_refs,a.created_at)::text,'UTF8'))
      where a.project_id=p_project_id),'[]'::jsonb),
    'entries',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'assetId',e.asset_id,'kind',e.kind,'category',e.category,
      'amountNative',e.amount_native,'currency',e.currency,'bookedAmountXof',e.booked_amount_xof,'cashDate',e.cash_date,
      'periodStart',e.period_start,'periodEnd',e.period_end,
      'verification',case when i.basis is null then e.verification else 'verified' end,
      'sourceVerification',e.verification,'confirmationBasis',i.basis,
      'verifiedBy',e.verified_by,'verifiedAt',e.verified_at,
      'recognitionMethod',e.recognition_method,'sourceRef',e.source_ref,'description',e.description,
      'updatedAt',e.updated_at,'voidedAt',e.voided_at,'voidReason',e.void_reason) order by e.created_at,e.id)
      from public.asset_operation_entries e join public.asset_operation_assets a on a.id=e.asset_id
      left join private.asset_import_evidence i
        on i.project_id=a.project_id and i.entity_kind='entry' and i.entity_id=e.id and e.verification='pending'
        and e.voided_at is null and i.evidence_digest=sha256(convert_to(to_jsonb(e)::text,'UTF8'))
      where a.project_id=p_project_id),'[]'::jsonb),
    'canWrite',public.has_app_role('admin','finance'),'asOf',statement_timestamp());
end $$;
revoke all on function public.asset_operations_read_rpc(uuid) from public,anon,service_role;
grant execute on function public.asset_operations_read_rpc(uuid) to authenticated;

-- Live relationship evidence follows reassignment and deletion transactionally.
-- No dependency on retired tables and no writable client-side membership flag.
create view private.customer_project_evidence with (security_invoker=true) as
with links(customer_id,source_kind,source_id,unit_id,building_id,retired) as (
  select customer_id,'lease',id,unit_id,null::uuid,false from public.lease_contracts
  union all select customer_id,'sale',id,unit_id,null,false from public.sale_contracts
  union all select customer_id,'booking',id,unit_id,null,false from public.daily_bookings
  union all select guest_customer_id,'guest',id,unit_id,null,false from public.daily_bookings
  union all select booking_agent_id,'agent',id,unit_id,null,false from public.daily_bookings
  union all select customer_id,'settlement',id,unit_id,null,false from public.lease_settlements
  union all select customer_id,'attachment',id,unit_id,null,false from public.attachments
  union all select customer_id,'receivable',id,unit_id,building_id,starts_with(coalesce(source_type,''),'cimac_')
    from public.receivables
  union all select customer_id,'payment',id,unit_id,null,starts_with(coalesce(source_type,''),'cimac_')
    or starts_with(coalesce(request_kind,''),'cimac_') from public.payments
  union all select p.customer_id,'ledger',l.id,l.unit_id,l.building_id,starts_with(coalesce(p.source_type,''),'cimac_')
    or starts_with(coalesce(p.request_kind,''),'cimac_')
    from public.payments p join public.ledger_entries l on l.payment_id=p.id
)
select s.customer_id,s.source_kind,s.source_id,p.id as project_id,p.code as project_code,
  s.retired or upper(btrim(coalesce(p.code,'')))='CIMAC'
    or coalesce(p.id='33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid,false) as retired,
  (s.unit_id is null or u.building_id=b.id) and (s.building_id is null or s.building_id=b.id) as consistent
from links s left join public.units u on u.id=s.unit_id
left join public.buildings b on b.id=u.building_id or b.id=s.building_id
left join public.projects p on p.id=b.project_id
where s.customer_id is not null;
revoke all on private.customer_project_evidence from public,anon,authenticated,service_role;

-- Closed project: take a one-time archive of references only (no PII).
-- Preserve the distinction between shared and archive-only customers. A new
-- generic link alone cannot reactivate a previously archive-only profile.
create table private.customer_archive_evidence (
  customer_id uuid primary key references public.customers(id),
  evidence jsonb not null check(jsonb_typeof(evidence)='array' and jsonb_array_length(evidence)>0),
  shared_at_cutover boolean not null,
  captured_at timestamptz not null default transaction_timestamp()
);
alter table private.customer_archive_evidence enable row level security;
revoke all on private.customer_archive_evidence from public,anon,authenticated,service_role;
with current_links as materialized (select * from private.customer_project_evidence),
retired_links(customer_id,source_kind,source_id) as (
  select customer_id,'membership',project_id from private.cimac_customer_memberships
  union all select customer_id,'billing',request_id from private.cimac_billing_requests
  union all select customer_id,'terms',id from private.cimac_fee_terms
  union all select customer_id,'reading',id from private.cimac_meter_readings
  union all select customer_id,'adjustment',id from private.cimac_collection_adjustments
  union all select customer_id,'reservation',request_id from private.cimac_reserved_contract_requests
  union all select customer_id,'receipt',id from public.cimac_apartment_paid_receipts
  union all select customer_id,'apartment',id from public.cimac_apartment_paid_reservations
  union all select customer_id,source_kind,source_id from current_links where retired
)
insert into private.customer_archive_evidence(customer_id,evidence,shared_at_cutover)
select a.customer_id,jsonb_agg(jsonb_build_array(a.source_kind,a.source_id) order by a.source_kind,a.source_id),
  exists(select from current_links l where l.customer_id=a.customer_id and l.project_code='SACSI'
    and not l.retired and l.consistent)
from retired_links a group by a.customer_id;

-- Evaluate the SACSI project permission once per statement, including for
-- customers without links. The owner sees restricted projects as well.
create function private.customer_scope_available()
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.current_user_role() is not null and not exists (
    select from public.projects p where p.code='SACSI' and not coalesce(public.can_access_project(p.id),false)
  );
$$;
revoke all on function private.customer_scope_available() from public,anon,service_role;
grant execute on function private.customer_scope_available() to authenticated;
create policy customer_scope_permission on public.customers as restrictive for all to authenticated
  using ((select private.customer_scope_available()))
  with check ((select private.customer_scope_available()));

-- Like the original restrictive RLS predicate this must read hidden references
-- without recursively selecting from customers. Only a boolean is returned.
create or replace function private.sacsi_customer_visible(p_customer uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.current_user_role() is not null and p_customer is not null
    and case
      when exists(select from private.customer_archive_evidence a where a.customer_id=p_customer and not a.shared_at_cutover)
        then false
      -- A valid SACSI relationship keeps the common identity visible even
      -- when another project's relationship is hidden by that project's RLS.
      when exists(select from private.customer_archive_evidence a where a.customer_id=p_customer)
        or exists(select from private.customer_project_evidence l where l.customer_id=p_customer
          and (l.retired or (l.project_id is not null and l.project_code is distinct from 'SACSI'
            and not coalesce(public.can_access_project(l.project_id),false))))
        then exists(select from private.customer_project_evidence l where l.customer_id=p_customer
          and l.project_code='SACSI' and l.consistent and not l.retired and public.can_access_project(l.project_id))
      else true
    end;
$$;
revoke all on function private.sacsi_customer_visible(uuid) from public,anon,service_role;
grant execute on function private.sacsi_customer_visible(uuid) to authenticated;
commit;
