begin;
set local lock_timeout='5s';
-- The admin repair must lock a concrete room and order and atomically append
-- its audit and request receipt. Only this private implementation has access
-- to the protected finance request journal. No direct grants to the journal.
create function private.sacsi_admin_repair(p_request_id uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); op text:=p_input->>'action'; target text:=p_input->>'targetStatus';
  unit_id_in uuid:=(p_input->>'unitId')::uuid; booking_id_in uuid:=(p_input->>'bookingId')::uuid;
  u public.units%rowtype; b public.daily_bookings%rowtype; task uuid;
  previous private.finance_operation_requests%rowtype; result jsonb; submitted jsonb;
begin
  if actor is null or (auth.jwt()->>'role') is distinct from 'authenticated'
    or public.has_app_role('admin') is not true or public.can_access_unit(unit_id_in) is not true then
    raise exception 'repairDenied' using errcode='42501'; end if;
  if p_request_id is null or op is null or op not in
      ('set_unit_status','create_cleaning_task','sync_daily_finance','undo_check_in')
      or coalesce(length(p_input->>'note'),0)>500 then raise exception 'repairInvalid'; end if;
  if not exists(select from public.units u1 join public.buildings h on h.id=u1.building_id
    join public.projects p on p.id=h.project_id where u1.id=unit_id_in and h.id=(p_input->>'buildingId')::uuid
    and p.code='SACSI' and public.can_access_project(p.id)) then raise exception 'repairDenied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('finance-operation:'||p_request_id,0));
  select * into previous from private.finance_operation_requests where request_id=p_request_id;
  if found then
    if previous.actor_id<>actor or previous.payload->'repair' is distinct from p_input
       or previous.operation is distinct from (case op when 'sync_daily_finance' then 'daily_sync'
          when 'undo_check_in' then 'daily_undo_checkin' else 'business_repair_'||op end)
    then raise exception 'requestIdConflict'; end if;
    return previous.result||jsonb_build_object('idempotent',true);
  end if;
  select * into strict u from public.units where id=unit_id_in for update;
  if u.building_id is distinct from (p_input->>'buildingId')::uuid or
     u.updated_at is distinct from (p_input->>'unitVersion')::timestamptz
     or u.status::text is distinct from p_input->>'unitStatus' then raise exception 'repairChanged'; end if;
  if op<>'set_unit_status' then
    select * into b from public.daily_bookings where id=booking_id_in and unit_id=u.id for update;
    if not found or b.status='cancelled' or b.updated_at is distinct from (p_input->>'bookingVersion')::timestamptz
      or b.status::text is distinct from p_input->>'bookingStatus' then raise exception 'repairChanged'; end if;
  elsif booking_id_in is not null then raise exception 'repairInvalid'; end if;

  -- Use the original order even when a later reservation exists. Never
  -- overwrite independent ownership or an active lease with a daily label.
  if op<>'sync_daily_finance' and (u.status in ('sold','leased')
    or exists(select from public.sale_contracts c where c.unit_id=u.id and c.status='active')
    or exists(select from public.lease_contracts c where c.unit_id=u.id and c.status='active'))
    then raise exception 'repairStatusConflict'; end if;
  if op in ('sync_daily_finance','undo_check_in') then
    submitted:=jsonb_build_object('bookingId',b.id,'expectedUpdatedAt',b.updated_at,
      'note',p_input->>'note','repair',p_input,'targetStatus',target);
    return public.finance_operation_rpc(case when op='sync_daily_finance' then 'daily_sync' else 'daily_undo_checkin' end,
      submitted,p_request_id);
  end if;
  if op='create_cleaning_task' then
    if b.status<>'checked_out' or coalesce(b.actual_check_out,b.check_out) is null
      or coalesce(b.actual_check_out,b.check_out)>(now() at time zone 'Africa/Abidjan')::date
      or u.operational_condition is distinct from 'normal'
      or u.status in ('leased','maintenance','locked','daily_occupied')
      or exists(select from public.daily_bookings d where d.unit_id=u.id and d.id<>b.id
         and (d.status='checked_in' or (d.status='checked_out' and
           coalesce(d.actual_check_out,d.check_out)>=coalesce(b.actual_check_out,b.check_out))))
      or exists(select from public.cleaning_tasks c where c.unit_id=u.id and
        (not c.is_completed or c.daily_booking_id=b.id)) then raise exception 'repairCleaningConflict'; end if;
    insert into public.cleaning_tasks(unit_id,daily_booking_id,is_completed)
      values(u.id,b.id,false) returning id into task;
    target:='cleaning_pending';
  elsif target is null or target not in ('available','reserved','daily_occupied','cleaning_pending','maintenance','locked')
    or (target='daily_occupied') is distinct from exists(select from public.daily_bookings d where d.unit_id=u.id and d.status='checked_in')
    or (target='cleaning_pending') is distinct from exists(select from public.cleaning_tasks c where c.unit_id=u.id and not c.is_completed)
    or (target in ('available','reserved') and
      (u.occupancy_verified is not true or u.construction_status is distinct from 'operational'
       or (target='reserved') is distinct from exists(select from public.daily_bookings d
          where d.unit_id=u.id and d.status='confirmed'
            and d.check_in<=(now() at time zone 'Africa/Abidjan')::date
            and coalesce(d.check_out,'infinity'::date)>(now() at time zone 'Africa/Abidjan')::date)))
    or (target not in ('maintenance','locked') and u.operational_condition is distinct from 'normal'
        and u.status not in ('maintenance','locked'))
    then raise exception 'repairStatusConflict'; end if;
  update public.units set status=target::public.unit_status,updated_at=clock_timestamp() where id=u.id;
  if not found then raise exception 'repairChanged'; end if;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,entity_label,before_data,after_data,metadata)
    values(actor,'business_repair_'||op,'unit',u.id,u.unit_no,jsonb_build_object('status',u.status),
      jsonb_build_object('status',target),jsonb_build_object('request_id',p_request_id,'unit_no',u.unit_no,
      'building_id',u.building_id,'booking_id',booking_id_in,'cleaning_task_id',task,'note',p_input->>'note'));
  result:=jsonb_build_object('success',true,'unit',u.id,'task',task);
  insert into private.finance_operation_requests(request_id,actor_id,operation,payload,result)
    values(p_request_id,actor,'business_repair_'||op,jsonb_build_object('repair',p_input),result);
  return result||jsonb_build_object('idempotent',false);
end $$;
revoke all on function private.sacsi_admin_repair(uuid,jsonb) from public,anon,service_role;
grant execute on function private.sacsi_admin_repair(uuid,jsonb) to authenticated;
create function public.sacsi_admin_repair_rpc(p_request_id uuid,p_input jsonb) returns jsonb
language sql security invoker set search_path='' as $$
  select private.sacsi_admin_repair(p_request_id,p_input)
$$;
revoke all on function public.sacsi_admin_repair_rpc(uuid,jsonb) from public,anon,service_role;
grant execute on function public.sacsi_admin_repair_rpc(uuid,jsonb) to authenticated;
commit;
