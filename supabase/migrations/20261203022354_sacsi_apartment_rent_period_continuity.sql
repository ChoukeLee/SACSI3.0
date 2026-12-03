begin;

-- An existing exact period is safe to reuse. A differently aligned period or
-- a later period with missing coverage needs review before scheduling resumes.
create function private.sacsi_apartment_rent_period_needs_review(
  p_contract_id uuid, p_start date, p_end date
) returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce(bool_or(r.service_period_start<=p_end and
    (r.service_period_start,r.service_period_end) is distinct from (p_start,p_end)),false)
    or count(*) filter (where r.service_period_start=p_start and r.service_period_end=p_end)>1
    or (count(*) filter (where r.service_period_start=p_start and r.service_period_end=p_end)=0
      and coalesce(bool_or(r.service_period_start>p_end),false))
  from public.receivables r
  where r.source_type='lease_contract' and r.source_id=p_contract_id
    and r.category='lease_rent' and r.status<>'cancelled'
    and r.management_status='managed'
    and coalesce(r.amount_native,r.amount_xof)>0
    and r.service_period_start is not null and r.service_period_end>=p_start
$$;
revoke all on function private.sacsi_apartment_rent_period_needs_review(uuid,date,date)
  from public,anon,authenticated,service_role;

do $billing$
declare
  definition text;
  anchor text;
begin
  definition:=pg_get_functiondef('private.ensure_sacsi11_monthly_rent_bill(uuid)'::regprocedure);
  anchor:=$old$  if plan.due_on is null or private.sacsi_apartment_rent_bill_conflicts($old$;
  if cardinality(string_to_array(definition,anchor))<>2 then
    raise exception 'Unexpected post-collection rent scheduling definition';
  end if;
  execute replace(definition,anchor,$new$  if plan.due_on is null or (
    private.is_sacsi_apartment_lease(c.unit_id) and
    private.sacsi_apartment_rent_period_needs_review(c.id,plan.period_start,plan.period_end)
  ) or private.sacsi_apartment_rent_bill_conflicts($new$);

  definition:=pg_get_functiondef('private.generate_sacsi_apartment_schedule(public.lease_contracts,public.units)'::regprocedure);
  anchor:=$old$    if due_on is not null and not private.sacsi_apartment_rent_bill_conflicts($old$;
  if cardinality(string_to_array(definition,anchor))<>2 then
    raise exception 'Unexpected apartment contract scheduling definition';
  end if;
  execute replace(definition,anchor,$new$    exit when private.sacsi_apartment_rent_period_needs_review(c.id,service_start,service_end);
    if due_on is not null and not private.sacsi_apartment_rent_bill_conflicts($new$);
end
$billing$;

commit;
