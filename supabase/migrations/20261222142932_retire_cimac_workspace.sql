begin;

-- Keep original project grants, signed documents, allocations, receipts and
-- audit evidence intact. The existing unit and building checks call this
-- predicate, including when invoked by privileged business functions.
CREATE OR REPLACE FUNCTION public.can_access_project(target_project_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.current_user_role() is not null and exists (
    select 1 from public.projects p where p.id=target_project_id and
      upper(btrim(p.code)) <> 'CIMAC' and p.id <> '33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid and
      (p.access_mode='open' or exists(select 1 from public.project_account_access a
        where a.project_id=p.id and a.account_id=auth.uid()))
  );
$function$;

-- Do not advertise the retired scope to admins editing current staff access.
CREATE OR REPLACE FUNCTION public.account_access_summary_rpc()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not public.has_app_role('admin') then raise exception 'accountPermissionDenied' using errcode='42501'; end if;
  return coalesce((with active_projects as (
    select p.* from public.projects p where upper(btrim(p.code)) <> 'CIMAC' and p.id <> '33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid
  ) select jsonb_agg(jsonb_build_object('email',u.email,'displayName',p.display_name,'role',p.role,
    'projectScope',case when exists(select 1 from active_projects project where project.access_mode='restricted'
      and not exists(select 1 from public.project_account_access a where a.project_id=project.id and a.account_id=p.id)) then 'restricted' else 'all' end,
    'projectNames',coalesce((select string_agg(project.display_name,', ' order by project.code) from active_projects project
      where project.access_mode='open' or exists(select 1 from public.project_account_access a where a.project_id=project.id and a.account_id=p.id)),'')) order by u.email)
    from public.user_profiles p join auth.users u on u.id=p.id),'[]'::jsonb);
end; $function$;

-- Prevent a client creating a replacement park or renaming another project to it.
create policy retired_project_identity on public.projects
  as restrictive for all to authenticated
  using (upper(btrim(code)) <> 'CIMAC' and id <> '33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid)
  with check (upper(btrim(code)) <> 'CIMAC' and id <> '33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid);

create policy current_account_projects on public.project_account_access
  as restrictive for select to authenticated using (public.can_access_project(project_id));

-- Shared documents and settlements predate the project-scoping policies.
create policy active_settlement_unit on public.lease_settlements
  as restrictive for all to authenticated using (unit_id in (select id from public.units));
create policy active_attachment_unit on public.attachments
  as restrictive for all to authenticated using (unit_id is null or unit_id in (select id from public.units));

-- Customer-level park headers can be independent of any individual unit.
create policy exclude_archived_payments on public.payments
  as restrictive for all to authenticated using (
    left(coalesce(source_type, ''), 6) <> 'cimac_' and left(coalesce(request_kind, ''), 6) <> 'cimac_'
  );
create policy exclude_archived_receivables on public.receivables
  as restrictive for all to authenticated using (left(coalesce(source_type, ''), 6) <> 'cimac_');
create policy visible_unassigned_ledger_payment on public.ledger_entries
  as restrictive for all to authenticated using (
    payment_id is null or unit_id is not null or building_id is not null
    or payment_id in (select id from public.payments)
  );

-- Cover overloads and direct SDK access. Keep only private helper privileges
-- required by shared payment policies, reconciliation and historical proofs.
do $retire$
declare entry record;
begin
  for entry in
    select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and p.proname ~ '(^|_)cimac_'
      and (n.nspname = 'public' or (n.nspname = 'private' and p.proname not in (
        'cimac_collection_visible', 'cimac_any_customer_payment_proof',
        'cimac_collection_reversed', 'cimac_adjustment_context',
        'cimac_customer_collection_proof', 'cimac_adjustment_payment_proof',
        'cimac_finance_authorized', 'cimac_collection_adjustments_valid',
        'cimac_effective_allocated_xof', 'cimac_collection_line_remaining'
      )))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', entry.signature);
  end loop;
end;
$retire$;

revoke all privileges on table
  public.cimac_apartment_paid_receipts, public.cimac_apartment_paid_reservations,
  public.cimac_apartment_profiles, public.cimac_apartment_reservations,
  private.cimac_customer_memberships, private.cimac_customer_unit_links
  from public, anon, authenticated;

commit;
