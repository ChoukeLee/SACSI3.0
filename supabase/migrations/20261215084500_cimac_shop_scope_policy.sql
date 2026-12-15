begin;
-- The pre-opening exclusion applies only to these three historical workflows.
-- It must not become an eligibility test on the general customer/asset directory.
create function private.cimac_shop_excluded_v1(workflow text, shop text)
returns boolean language sql immutable security invoker set search_path='' as $$
  select case
    when workflow in ('finance_completion','preopening_maintenance','reserved_contracts')
      then shop is null or shop = any(array['231']::text[])
    else true
  end;
$$;
revoke all on function private.cimac_shop_excluded_v1(text,text) from public,anon,authenticated,service_role;
comment on function private.cimac_shop_excluded_v1(text,text) is
  'CIMAC shop scope v1. Preserves preopening, finance completion and reservation-draft exclusions. Revisions require a reviewed migration.';

-- Preserve the entire transaction body, grants and caller checks. Stop on any
-- unexpected upstream expression rather than silently leaving partial coverage.
do $migrate$
declare r record; body text; anchor text;
begin
  for r in select * from (values
    ('private.cimac_validate_scope(jsonb)','c.unit_no','preopening_maintenance'),
    ('private.cimac_validate_scope(jsonb)','n','preopening_maintenance'),
    ('private.cimac_finance_contract(uuid,uuid,text)','u.unit_no','finance_completion'),
    ('private.cimac_finance_validate_scope(jsonb)','u.unit_no','finance_completion'),
    ('private.execute_cimac_finance(jsonb,jsonb,timestamptz,text)','value->>''unit_no''','finance_completion'),
    ('private.cimac_materialize_reserved_contracts(uuid,jsonb)','u.unit_no','reserved_contracts')
  ) as guards(signature,expression,workflow)
  loop
    select pg_get_functiondef(oid) into strict body from pg_proc
      where oid=r.signature::regprocedure and prosecdef;
    anchor:=r.expression||'=''231''';
    if length(body)-length(replace(body,anchor,''))<>length(anchor) then
      raise exception 'CimacShopPolicyDrift: %',r.signature;
    end if;
    execute replace(body,anchor,format('private.cimac_shop_excluded_v1(%L,%s)',r.workflow,r.expression));
  end loop;
end; $migrate$;
commit;
