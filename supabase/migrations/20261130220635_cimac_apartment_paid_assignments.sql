begin;
set local lock_timeout='5s';

-- The receipt allocation is historical. The assignment owns today's room.
lock table public.cimac_apartment_paid_reservations in access exclusive mode;
create table private.cimac_apartment_paid_assignments (
  reservation_id uuid primary key references public.cimac_apartment_paid_reservations(id),
  unit_id uuid not null unique references public.units(id),
  updated_at timestamptz not null
);
alter table private.cimac_apartment_paid_assignments enable row level security;
revoke all on private.cimac_apartment_paid_assignments from public,anon,authenticated,service_role;
insert into private.cimac_apartment_paid_assignments(reservation_id,unit_id,updated_at)
select id,unit_id,recorded_at from public.cimac_apartment_paid_reservations;

create function private.cimac_apartment_paid_assign_on_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into private.cimac_apartment_paid_assignments(reservation_id,unit_id,updated_at)
  values(new.id,new.unit_id,new.recorded_at);
  return new;
end; $$;
revoke all on function private.cimac_apartment_paid_assign_on_insert() from public,anon,authenticated,service_role;
create trigger cimac_apartment_paid_assign_on_insert
after insert on public.cimac_apartment_paid_reservations
for each row execute function private.cimac_apartment_paid_assign_on_insert();

alter table public.cimac_apartment_paid_reservations
  drop constraint cimac_apartment_paid_reservations_unit_id_key;
create index cimac_apartment_paid_original_unit_idx on public.cimac_apartment_paid_reservations(unit_id);

create or replace function private.guard_cimac_paid_double_booking() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='reserved' and exists(select 1 from private.cimac_apartment_paid_assignments where unit_id=new.unit_id) then
    raise exception 'CimacApartmentPaidAlreadyReserved' using errcode='40001';
  end if;
  return new;
end; $$;

-- Use effective rooms for availability and workbench reads, leaving receipt
-- verification, financial context, and original unit identifiers historical.
do $compatibility$
declare definition text; anchor text;
begin
  definition:=pg_get_functiondef('private.cimac_apartment_paid_execute(jsonb)'::regprocedure);
  anchor:='exists(select 1 from public.cimac_apartment_paid_reservations where unit_id=u.id)';
  if (length(definition)-length(replace(definition,anchor,'')))<>length(anchor) then
    raise exception 'CimacApartmentPaidAssignmentExecuteDrift';
  end if;
  execute replace(definition,anchor,'exists(select 1 from private.cimac_apartment_paid_assignments where unit_id=u.id)');

  definition:=pg_get_functiondef('private.cimac_paid_result(uuid)'::regprocedure);
  anchor:=$old$return jsonb_build_object('success',true,'idempotent',true,'data',data||jsonb_build_object('verification',verification));$old$;
  if (length(definition)-length(replace(definition,anchor,'')))<>length(anchor) then
    raise exception 'CimacApartmentPaidAssignmentProofDrift';
  end if;
  execute replace(definition,anchor,$new$
  if (select count(*) from public.cimac_apartment_paid_reservations r
      join private.cimac_apartment_paid_assignments a on a.reservation_id=r.id
      where r.receipt_id=parent.id)<>jsonb_array_length(j.request_data->'rooms') then
    raise exception 'CimacApartmentPaidVerificationFailed';
  end if;

  -- Once a receipt's room was reassigned, a later contract or hold at the old
  -- room is unrelated to that receipt. Reuse the immutable original proof,
  -- while keeping the live money-to-journal checks and live money rows above.
  if exists(
    select 1 from public.cimac_apartment_paid_reservations r
    join private.cimac_apartment_paid_assignments a on a.reservation_id=r.id
    where r.receipt_id=parent.id and a.updated_at<>r.recorded_at
  ) then
    select a.after_data into verification from public.audit_logs a
    where a.entity_type='cimac_apartment_paid_receipt' and a.entity_id=p_id
      and a.actor_id=j.actor_id and a.metadata->'request'=j.request_data;
    if jsonb_typeof(verification) is distinct from 'object'
      or (verification->'receipt')-'recorded_at' is distinct from to_jsonb(parent)-'recorded_at'
      or (verification->'receipt'->>'recorded_at')::timestamptz is distinct from parent.recorded_at then
      raise exception 'CimacApartmentPaidVerificationFailed';
    end if;
    verification:=verification||jsonb_build_object('payments',ps,'ledger',ls);
  end if;
  return jsonb_build_object('success',true,'idempotent',true,'data',data||jsonb_build_object('verification',verification));$new$);
end; $compatibility$;

create function private.cimac_apartment_paid_assignment_read(p_building_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if p_building_id is distinct from private.cimac_paid_scope(false) then
    raise exception 'CimacApartmentPaidDenied' using errcode='42501';
  end if;
  return jsonb_build_object(
    'buildingId',p_building_id,
    'receipts',coalesce((select jsonb_agg(to_jsonb(r) order by recorded_at,id)
      from public.cimac_apartment_paid_receipts r where r.building_id=p_building_id),'[]'),
    'reservations',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('unit_id',a.unit_id) order by a.unit_id)
      from public.cimac_apartment_paid_reservations r
      join private.cimac_apartment_paid_assignments a on a.reservation_id=r.id
      where r.building_id=p_building_id),'[]')
  );
end; $$;
revoke all on function private.cimac_apartment_paid_assignment_read(uuid) from public,anon,authenticated,service_role;
grant execute on function private.cimac_apartment_paid_assignment_read(uuid) to authenticated;

create or replace function public.cimac_apartment_paid_receipts_read_rpc(p_building_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.cimac_apartment_paid_assignment_read($1);
$$;

create unique index cimac_apartment_paid_assignment_audit_once on public.audit_logs(entity_id)
where entity_type='cimac_apartment_paid_assignment';

create function private.guard_cimac_apartment_paid_assignment_audit() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op<>'INSERT' and old.entity_type='cimac_apartment_paid_assignment' then
    raise exception 'CimacApartmentPaidAssignmentAuditImmutable' using errcode='42501';
  end if;
  if tg_op<>'DELETE' and new.entity_type='cimac_apartment_paid_assignment' then
    if tg_op<>'INSERT' or auth.uid() is not null
      or not pg_has_role(current_user,(select relowner from pg_class where oid='private.cimac_apartment_paid_assignments'::regclass),'USAGE')
      or new.actor_id is not null or new.actor_role is distinct from current_user::text
      or new.action is distinct from 'transfer' then
      raise exception 'CimacApartmentPaidAssignmentAuditDenied' using errcode='42501';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end; $$;
revoke all on function private.guard_cimac_apartment_paid_assignment_audit() from public,anon,authenticated,service_role;
create trigger guard_cimac_apartment_paid_assignment_audit
before insert or update or delete on public.audit_logs
for each row execute function private.guard_cimac_apartment_paid_assignment_audit();

-- Database maintenance only. Never impersonate a user or create a cash entry.
create function private.cimac_apartment_paid_move(
  p_request_id uuid, p_reservation_id uuid, p_from_unit_id uuid, p_to_unit_id uuid,
  p_expected_assignment_updated_at timestamptz, p_reason text
) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  prior public.audit_logs%rowtype;
  paid public.cimac_apartment_paid_reservations%rowtype;
  before_assignment private.cimac_apartment_paid_assignments%rowtype;
  after_assignment private.cimac_apartment_paid_assignments%rowtype;
  from_profile public.cimac_apartment_profiles%rowtype;
  to_profile public.cimac_apartment_profiles%rowtype;
  request_json jsonb;
  locked_count integer;
  unit_ids uuid[]:=array[p_from_unit_id,p_to_unit_id];
begin
  if auth.uid() is not null
    or not pg_has_role(current_user,(select relowner from pg_class where oid='private.cimac_apartment_paid_assignments'::regclass),'USAGE') then
    raise exception 'CimacApartmentPaidAssignmentDenied' using errcode='42501';
  end if;
  if p_request_id is null or p_reservation_id is null or p_from_unit_id is null or p_to_unit_id is null
    or p_from_unit_id=p_to_unit_id or p_expected_assignment_updated_at is null or not isfinite(p_expected_assignment_updated_at)
    or p_reason is null or length(btrim(p_reason)) not between 1 and 2000 then
    raise exception 'CimacApartmentPaidAssignmentInvalid' using errcode='22023';
  end if;
  request_json:=jsonb_build_object(
    'requestId',p_request_id,'reservationId',p_reservation_id,'fromUnitId',p_from_unit_id,'toUnitId',p_to_unit_id,
    'expectedAssignmentUpdatedAt',to_char(p_expected_assignment_updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'reason',btrim(p_reason)
  );
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into prior from public.audit_logs
    where entity_type='cimac_apartment_paid_assignment' and entity_id=p_request_id;
  if found then
    if prior.actor_role is distinct from current_user::text or prior.metadata->'request' is distinct from request_json then
      raise exception 'CimacApartmentPaidAssignmentRequestConflict' using errcode='22023';
    end if;
    if not exists(select 1 from private.cimac_apartment_paid_assignments
      where reservation_id=p_reservation_id and unit_id=p_to_unit_id and updated_at=(prior.after_data->>'updated_at')::timestamptz) then
      raise exception 'CimacApartmentPaidAssignmentChanged' using errcode='40001';
    end if;
    return jsonb_build_object('requestId',p_request_id,'reservationId',p_reservation_id,
      'fromUnitId',p_from_unit_id,'toUnitId',p_to_unit_id,
      'updatedAt',(prior.after_data->>'updated_at')::timestamptz,'idempotent',true);
  end if;
  if private.cimac_finance_request_conflict(p_request_id)
    or exists(select 1 from private.cimac_apartment_paid_requests where request_id=p_request_id)
    or exists(select 1 from public.audit_logs where entity_id=p_request_id) then
    raise exception 'CimacApartmentPaidAssignmentRequestConflict' using errcode='22023';
  end if;

  -- The paid-entry and unpaid-reservation paths lock these rows in the same order.
  perform 1 from public.units where id=any(unit_ids) order by id for update;
  get diagnostics locked_count=row_count;
  if locked_count<>2 then raise exception 'CimacApartmentPaidAssignmentScopeChanged'; end if;
  select * into before_assignment from private.cimac_apartment_paid_assignments
    where reservation_id=p_reservation_id for update;
  if before_assignment.unit_id is distinct from p_from_unit_id
    or before_assignment.updated_at is distinct from p_expected_assignment_updated_at then
    raise exception 'CimacApartmentPaidAssignmentChanged' using errcode='40001';
  end if;
  select * into strict paid from public.cimac_apartment_paid_reservations where id=p_reservation_id;
  if not exists(
    select 1 from public.cimac_apartment_paid_receipts receipt
    join private.cimac_apartment_paid_requests request on request.request_id=receipt.request_id
    join public.audit_logs audit on audit.entity_id=receipt.request_id
      and audit.entity_type='cimac_apartment_paid_receipt' and audit.actor_id=request.actor_id
    where receipt.id=paid.receipt_id and request.status='completed'
      and audit.metadata->'request'=request.request_data
      and audit.after_data->'receipt'->>'id'=receipt.id::text
      and audit.after_data->'reservations' @> jsonb_build_array(jsonb_build_object('id',paid.id,'unit_id',paid.unit_id))
  ) then
    raise exception 'CimacApartmentPaidVerificationFailed';
  end if;
  if (select count(*) from public.units u
      join public.cimac_apartment_profiles a on a.unit_id=u.id and a.building_id=u.building_id
      join public.buildings b on b.id=u.building_id join public.projects p on p.id=b.project_id
      where u.id=any(unit_ids) and u.building_id=paid.building_id
        and p.code='CIMAC' and b.code='CIMAC-B17' and p.is_active and b.is_active
        and u.kind='apartment' and u.asset_subtype='apartment' and u.code='CIMAC-B17-'||u.unit_no
        and u.unit_no=(a.floor_number*100+a.room_suffix)::text
        and u.construction_status='operational' and u.operational_condition='normal' and u.status='available')<>2 then
    raise exception 'CimacApartmentPaidAssignmentScopeChanged';
  end if;
  select * into strict from_profile from public.cimac_apartment_profiles where unit_id=p_from_unit_id;
  select * into strict to_profile from public.cimac_apartment_profiles where unit_id=p_to_unit_id;
  if paid.monthly_rent_xof is distinct from from_profile.monthly_rent_xof
    or row(from_profile.bedrooms,from_profile.monthly_rent_xof,from_profile.monthly_property_fee_xof,
      from_profile.deposit_months,from_profile.rent_prepay_months,from_profile.property_prepay_months)
      is distinct from row(to_profile.bedrooms,to_profile.monthly_rent_xof,to_profile.monthly_property_fee_xof,
        to_profile.deposit_months,to_profile.rent_prepay_months,to_profile.property_prepay_months) then
    raise exception 'CimacApartmentPaidAssignmentTermsMismatch';
  end if;
  if exists(select 1 from private.cimac_apartment_paid_assignments where unit_id=p_to_unit_id)
    or exists(select 1 from public.cimac_apartment_reservations where unit_id=any(unit_ids) and status='reserved')
    or exists(select 1 from public.lease_contracts where unit_id=any(unit_ids) and status in ('draft','active'))
    or exists(select 1 from public.daily_bookings where unit_id=any(unit_ids) and status in ('confirmed','checked_in'))
    or exists(select 1 from public.sale_contracts where unit_id=any(unit_ids))
    or exists(select 1 from public.unit_operational_position where id=any(unit_ids) and (lease_occupied or daily_occupied)) then
    raise exception 'CimacApartmentPaidAssignmentBusinessConflict' using errcode='40001';
  end if;
  update private.cimac_apartment_paid_assignments
    set unit_id=p_to_unit_id,updated_at=greatest(clock_timestamp(),before_assignment.updated_at+interval '1 microsecond')
    where reservation_id=p_reservation_id and unit_id=p_from_unit_id and updated_at=p_expected_assignment_updated_at
    returning * into strict after_assignment;
  insert into public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
    values(null,current_user,'transfer','cimac_apartment_paid_assignment',p_request_id,
      to_jsonb(before_assignment),to_jsonb(after_assignment),
      jsonb_build_object('request',request_json,'receiptId',paid.receipt_id,'originalUnitId',paid.unit_id,
        'buildingId',paid.building_id,'recordsMoney',false,'source','database_maintenance'));
  return jsonb_build_object('requestId',p_request_id,'reservationId',p_reservation_id,
    'fromUnitId',p_from_unit_id,'toUnitId',p_to_unit_id,'updatedAt',after_assignment.updated_at,'idempotent',false);
end; $$;
revoke all on function private.cimac_apartment_paid_move(uuid,uuid,uuid,uuid,timestamptz,text)
from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
