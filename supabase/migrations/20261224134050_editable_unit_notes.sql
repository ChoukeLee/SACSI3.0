begin;

-- Invoker execution keeps the existing unit/project RLS and audit policies.
create function public.update_unit_notes_rpc(
  p_unit_id uuid,
  p_expected_notes text,
  p_notes text
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  prior_notes text;
  next_notes text := nullif(regexp_replace(p_notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  saved_notes text;
begin
  if actor is null or not coalesce(public.has_app_role('admin'), false)
    or not coalesce(public.can_access_unit(p_unit_id), false)
  then raise exception 'unitNotesDenied' using errcode = '42501'; end if;
  if char_length(next_notes) > 4000 then
    raise exception 'unitNotesInvalid' using errcode = '22023';
  end if;

  select u.notes into prior_notes from public.units u
  join public.buildings b on b.id=u.building_id
  join public.projects p on p.id=b.project_id
  where u.id=p_unit_id and p.code='SACSI'
  for update of u;
  if not found then raise exception 'unitNotesDenied' using errcode = '42501'; end if;
  if prior_notes is distinct from p_expected_notes then
    return jsonb_build_object('status','conflict','notes',prior_notes);
  end if;
  if prior_notes is not distinct from next_notes then
    return jsonb_build_object('status','saved','notes',prior_notes);
  end if;

  update public.units set notes=next_notes where id=p_unit_id returning notes into strict saved_notes;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,metadata)
  values(actor,'update_unit_notes','unit',p_unit_id,
    jsonb_build_object('notes',prior_notes),jsonb_build_object('notes',saved_notes),
    jsonb_build_object('channel','sacsi_web'));
  return jsonb_build_object('status','saved','notes',saved_notes);
end;
$$;
revoke all on function public.update_unit_notes_rpc(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.update_unit_notes_rpc(uuid,text,text) to authenticated;
commit;
