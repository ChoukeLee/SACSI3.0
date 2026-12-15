begin;

-- The authenticated session still has to pass both customers and audit_logs RLS.
-- A failed audit insert must abort the same statement as the customer change.
create function public.customer_profile_save_rpc(
  p_operation text, p_customer_id uuid, p_patch jsonb, p_expected_updated_at timestamptz
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  saved public.customers%rowtype;
  fields text[];
begin
  if actor is null or public.current_user_role()::text is null
     or public.current_user_role()::text not in ('admin','finance','rental_sales') then
    raise exception 'CustomerProfileAccessDenied' using errcode='42501';
  end if;
  if p_operation is null or p_operation not in ('create','update')
     or (p_operation='create' and (p_customer_id is not null or p_expected_updated_at is not null))
     or (p_operation='update' and p_customer_id is null)
     or jsonb_typeof(p_patch) is distinct from 'object' or p_patch='{}'::jsonb then
    raise exception 'CustomerProfileInvalid';
  end if;
  if exists(select 1 from jsonb_each(p_patch) e
    where e.key not in ('name','gender','document_type','encrypted_document_no','phone','notes')
       or jsonb_typeof(e.value) not in ('string','null'))
    or ((p_operation='create' or p_patch ? 'name') and
        coalesce(length(btrim(p_patch->>'name')),0)<2) then
    raise exception 'CustomerProfileInvalid';
  end if;

  if p_operation='create' then
    insert into public.customers(name,gender,document_type,encrypted_document_no,phone,notes)
      values(btrim(p_patch->>'name'),p_patch->>'gender',p_patch->>'document_type',
             p_patch->>'encrypted_document_no',p_patch->>'phone',p_patch->>'notes')
      returning * into strict saved;
  else
    update public.customers c set
      name=case when p_patch ? 'name' then btrim(p_patch->>'name') else c.name end,
      gender=case when p_patch ? 'gender' then p_patch->>'gender' else c.gender end,
      document_type=case when p_patch ? 'document_type' then p_patch->>'document_type' else c.document_type end,
      encrypted_document_no=case when p_patch ? 'encrypted_document_no' then p_patch->>'encrypted_document_no' else c.encrypted_document_no end,
      phone=case when p_patch ? 'phone' then p_patch->>'phone' else c.phone end,
      notes=case when p_patch ? 'notes' then p_patch->>'notes' else c.notes end,
      updated_at=clock_timestamp()
    where c.id=p_customer_id and (p_expected_updated_at is null or c.updated_at=p_expected_updated_at)
    returning * into saved;
    if not found then return null; end if;
  end if;
  -- Record names only, never duplicate identity, document or contact values into the journal.
  select array_agg(k order by k) into fields from jsonb_object_keys(p_patch) k;
  insert into public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,metadata)
  values(actor,public.current_user_role(),p_operation,'customer',saved.id,
    jsonb_build_object('updated_fields',fields,'profile_version',saved.updated_at));
  if not found then raise exception 'CustomerAuditMissing'; end if;
  return to_jsonb(saved);
end; $$;
revoke all on function public.customer_profile_save_rpc(text,uuid,jsonb,timestamptz) from public,anon,service_role;
grant execute on function public.customer_profile_save_rpc(text,uuid,jsonb,timestamptz) to authenticated;
commit;
