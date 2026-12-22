begin;

-- These three link columns lacked a leading index in the rebuild baseline.
-- The visibility test runs once per candidate in the customer directory.
create index if not exists daily_bookings_customer_scope_idx on public.daily_bookings(customer_id);
create index if not exists lease_settlements_customer_scope_idx on public.lease_settlements(customer_id);
create index if not exists attachments_customer_scope_idx on public.attachments(customer_id);

-- The global customer table also contains people with documentary links only.
-- Read the original links even once the park tables are closed to employees.
-- Do not read customers here: this predicate runs inside its own RLS policy.
create function private.sacsi_customer_visible(p_customer uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with receipts as materialized (
    select id, unit_id, left(coalesce(source_type, ''), 6) = 'cimac_'
      or left(coalesce(request_kind, ''), 6) = 'cimac_' as retired
    from public.payments where customer_id = p_customer
  ), sources(unit_id, building_id, retired) as (
    select unit_id, null::uuid, false from public.lease_contracts where customer_id = p_customer
    union all select unit_id, null, false from public.sale_contracts where customer_id = p_customer
    union all select unit_id, null, false from public.daily_bookings
      where customer_id = p_customer or guest_customer_id = p_customer or booking_agent_id = p_customer
    union all select unit_id, null, false from public.lease_settlements where customer_id = p_customer
    union all select unit_id, null, false from public.attachments where customer_id = p_customer
    union all select unit_id, building_id, left(coalesce(source_type, ''), 6) = 'cimac_'
      from public.receivables where customer_id = p_customer
    union all select unit_id, null, retired from receipts
    union all select l.unit_id, l.building_id, p.retired from receipts p
      join public.ledger_entries l on l.payment_id = p.id
  ), links as materialized (
    select p.id, p.code, s.retired, (s.unit_id is null or u.building_id = b.id)
      and (s.building_id is null or s.building_id = b.id) as consistent
    from sources s left join public.units u on u.id = s.unit_id
    left join public.buildings b on b.id = u.building_id or b.id = s.building_id
    left join public.projects p on p.id = b.project_id
  )
  select public.current_user_role() is not null and (
    exists (select from links where code = 'SACSI' and not retired and consistent and public.can_access_project(id))
    or not exists (
      select from links where retired or upper(btrim(code)) = 'CIMAC' or id = '33c1528b-6c2f-45fd-bbf1-92863765809a'::uuid
      union all select from private.cimac_customer_memberships where customer_id = p_customer
      union all select from private.cimac_billing_requests where customer_id = p_customer
      union all select from private.cimac_fee_terms where customer_id = p_customer
      union all select from private.cimac_meter_readings where customer_id = p_customer
      union all select from private.cimac_collection_adjustments where customer_id = p_customer
      union all select from private.cimac_reserved_contract_requests where customer_id = p_customer
      union all select from public.cimac_apartment_paid_receipts where customer_id = p_customer
      union all select from public.cimac_apartment_paid_reservations where customer_id = p_customer
    )
  );
$$;
revoke all on function private.sacsi_customer_visible(uuid) from public, anon, service_role;
grant execute on function private.sacsi_customer_visible(uuid) to authenticated;

-- Both the directory and the version-checked, audited profile RPC run as the
-- caller. Keep the existing role policies and narrow them for all operations.
create policy sacsi_customer_archive_boundary on public.customers
  as restrictive for all to authenticated
  using (private.sacsi_customer_visible(id))
  with check (private.sacsi_customer_visible(id));

commit;
