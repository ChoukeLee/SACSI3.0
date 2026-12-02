begin;

-- Enable the existing post-collection schedule for SACSI apartment leases.
-- The schedule uses the contractual payment cycle and the proven coverage cutoff.
create function private.sacsi_apartment_cycle_months(cycle text)
returns integer language sql immutable set search_path='' as $$
  select case cycle
    when 'monthly' then 1 when 'two_months' then 2 when 'quarterly' then 3
    when 'semiannual' then 6 when 'annual' then 12
  end
$$;
revoke all on function private.sacsi_apartment_cycle_months(text) from public,anon,authenticated,service_role;

create or replace function private.sacsi11_monthly_rent_basis(
  c public.lease_contracts, p_paid_through date
) returns table(enabled boolean, period_start date, period_end date, due_on date, period_source text, bill_note text)
language plpgsql stable security invoker set search_path='' as $$
declare
  cycle_months integer:=private.sacsi_apartment_cycle_months(c.payment_cycle);
  monthly_amount numeric:=case when c.rent_currency='XOF' then c.monthly_rent_xof else c.monthly_rent_amount end;
  month_start date;
  next_month date;
  cycle_end_month date;
  original_day integer;
  service_day integer;
  candidate_due date;
begin
  select exists (
    select 1 from public.units u
    join public.buildings b on b.id=u.building_id
    join public.projects p on p.id=b.project_id
    where u.id=c.unit_id and p.code='SACSI'
      and (u.asset_subtype='apartment' or (u.asset_subtype is null and u.kind='apartment'))
  ) into enabled;
  if not enabled or c.status<>'active' or c.commencement_state<>'started'
    or c.actual_end_date is not null or cycle_months is null
    or c.payment_day is null or c.payment_day not between 1 and 31
    or monthly_amount is null or monthly_amount<=0
    or monthly_amount::text in ('NaN','Infinity','-Infinity')
    or c.start_date is null or not isfinite(c.start_date) or c.start_date>current_date
    or p_paid_through is null or not isfinite(p_paid_through) or p_paid_through<c.start_date-1
    or p_paid_through>c.start_date+interval '50 years'
    or exists (
      select 1 from public.lease_contracts lc
      where lc.unit_id=c.unit_id and lc.id<>c.id and lc.status='active'
    ) then
    return next; return;
  end if;

  period_start:=p_paid_through+1;
  if period_start<c.start_date+coalesce(c.rent_free_days,0) then
    return next; return;
  end if;
  month_start:=date_trunc('month',period_start)::date;
  next_month:=(month_start+interval '1 month')::date;
  cycle_end_month:=(month_start+make_interval(months=>cycle_months))::date;
  original_day:=extract(day from c.start_date)::integer;
  service_day:=extract(day from period_start)::integer;
  -- Preserve the anniversary after a month with fewer days.
  if service_day=least(original_day,next_month-month_start) then
    service_day:=original_day;
  end if;
  period_end:=cycle_end_month+least(service_day,
    (cycle_end_month+interval '1 month')::date-cycle_end_month)-2;
  candidate_due:=month_start+least(c.payment_day,next_month-month_start)-1;
  if candidate_due<period_start then
    candidate_due:=next_month+least(c.payment_day,(next_month+interval '1 month')::date-next_month)-1;
  end if;
  if candidate_due>period_end or (c.expected_end_confirmed and
    (c.expected_end_date is null or not isfinite(c.expected_end_date) or period_end>c.expected_end_date)) then
    return next; return;
  end if;

  due_on:=candidate_due;
  if c.payment_cycle='monthly' then
    -- Existing generated monthly invoices retain their correction fingerprints.
    period_source:='【月付排账】依据已确认付款日和连续缴租覆盖';
    bill_note:=format('【月付排账】根据租金已缴至日期 %s 和每月 %s 日付款生成',p_paid_through,c.payment_day);
  else
    period_source:='【周期排账】依据租约付款周期、付款日和连续缴租覆盖';
    bill_note:=format('【周期排账】根据租金已缴至日期 %s、%s 个月付款周期和每月 %s 日付款生成',
      p_paid_through,cycle_months,c.payment_day);
  end if;
  return next;
end
$$;

-- Use the same overlap rules for preflight and live generation.
create function private.sacsi_apartment_rent_bill_conflicts(
  p_contract_id uuid, p_start date, p_end date, p_due date
) returns boolean language sql stable security invoker set search_path='' as $$
  select exists (
    select 1 from public.receivables r
    where r.source_type='lease_contract' and r.source_id=p_contract_id
      and r.category='lease_rent' and r.status<>'cancelled'
      and (
        r.due_date=p_due
        or (r.service_period_end>=p_start and
          (r.service_period_start is null or r.service_period_start<=p_end))
        or (r.service_period_end is null and (
          r.due_date between p_start and p_end
          or (r.status in ('pending','partial','overdue') and
            coalesce(r.amount_native,r.amount_xof)>coalesce(r.paid_amount_native,r.paid_amount_xof))
        ))
      )
  )
$$;
revoke all on function private.sacsi_apartment_rent_bill_conflicts(uuid,date,date,date)
  from public,anon,authenticated,service_role;

create or replace function private.ensure_sacsi11_monthly_rent_bill(p_contract_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
  c public.lease_contracts%rowtype;
  u public.units%rowtype;
  plan record;
  bill public.receivables%rowtype;
  cycle_amount numeric;
begin
  select * into strict c from public.lease_contracts where id=p_contract_id for update;
  select * into strict plan from private.sacsi11_monthly_rent_basis(c,c.paid_through_date);
  if plan.due_on is null or private.sacsi_apartment_rent_bill_conflicts(
    c.id,plan.period_start,plan.period_end,plan.due_on
  ) then return null; end if;

  select * into strict u from public.units where id=c.unit_id;
  cycle_amount:=private.sacsi_apartment_cycle_months(c.payment_cycle)
    *case when c.rent_currency='XOF' then c.monthly_rent_xof else c.monthly_rent_amount end;
  insert into public.receivables(
    building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,
    amount_xof,paid_amount_xof,amount_native,paid_amount_native,status,currency,notes,
    service_period_start,service_period_end,service_period_source
  ) values (
    u.building_id,c.unit_id,c.customer_id,'lease_contract',c.id,'lease_rent',
    u.unit_no||' 长租下一期租金',plan.due_on,
    case when c.rent_currency='XOF' then cycle_amount else 0 end,0,
    case when c.rent_currency<>'XOF' then cycle_amount end,
    case when c.rent_currency<>'XOF' then 0 end,
    case when plan.due_on<current_date then 'overdue' else 'pending' end,
    c.rent_currency,plan.bill_note,plan.period_start,plan.period_end,plan.period_source
  ) returning * into bill;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,after_data,metadata)
  values(auth.uid(),'schedule_apartment_rent_bill','receivable',bill.id,to_jsonb(bill),
    jsonb_build_object('contract_id',c.id,'paid_through',c.paid_through_date,'payment_cycle',c.payment_cycle));
  return bill.id;
end
$$;

-- Keep the narrow period correction able to recognize untouched automatic bills.
do $update$
declare
  definition text:=pg_get_functiondef('private.correct_lease_rent_period(uuid,jsonb,uuid)'::regprocedure);
  old_text text:=$old$rr.amount_xof=c.monthly_rent_xof
   and coalesce(rr.management_status::text,'managed')='managed'$old$;
  new_text text:=$new$coalesce(rr.management_status::text,'managed')='managed'$new$;
begin
  if cardinality(string_to_array(definition,old_text))<>2
    or cardinality(string_to_array(definition,
      $old$(rr.due_date=c.paid_through_date+1 and rr.service_period_start is null$old$))<>2
    or cardinality(string_to_array(definition,$old$or (old_plan.enabled and rr.currency='XOF'$old$))<>2 then
    raise exception 'Unexpected lease rent period correction definition';
  end if;
  definition:=replace(definition,old_text,new_text);
  definition:=replace(definition,
    $old$(rr.due_date=c.paid_through_date+1 and rr.service_period_start is null$old$,
    $new$(rr.amount_xof=c.monthly_rent_xof and rr.due_date=c.paid_through_date+1 and rr.service_period_start is null$new$);
  definition:=replace(definition,$old$or (old_plan.enabled and rr.currency='XOF'$old$,
    $new$or (old_plan.enabled and rr.currency='XOF'
       and rr.amount_xof=c.monthly_rent_xof*private.sacsi_apartment_cycle_months(c.payment_cycle)$new$);
  execute definition;
end
$update$;

-- The legacy native-currency RPC advances coverage directly. Schedule only after
-- that transaction's receipt and allocations are complete; other callers already
-- call the same scheduler and the overlap guard makes this idempotent.
create function private.follow_native_apartment_rent_coverage()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is not null and public.has_app_role('admin','finance')
    and public.can_access_unit(new.unit_id)
    and exists (
      select 1 from public.lease_contracts c
      join public.payments p on p.source_id=c.id and p.unit_id=c.unit_id
        and p.customer_id=c.customer_id and p.currency=c.rent_currency
      join public.audit_logs a on a.entity_id=p.id
      where c.id=new.id and c.paid_through_date=new.paid_through_date
        and p.source_type='lease_rent' and p.request_kind='native_lease_rent'
        and p.native_settlement and p.reversal_of_payment_id is null
        and a.action='create' and a.entity_type='native_lease_rent' and a.actor_id=auth.uid()
        and a.xmin=pg_current_xact_id_if_assigned()::xid
        and a.metadata->>'contract_id'=new.id::text
        and a.metadata->>'paid_through_date'=new.paid_through_date::text
    ) then
    perform private.ensure_sacsi11_monthly_rent_bill(new.id);
  end if;
  return null;
end
$$;
revoke all on function private.follow_native_apartment_rent_coverage()
  from public,anon,authenticated,service_role;
create constraint trigger follow_native_apartment_rent_coverage
  after update of paid_through_date on public.lease_contracts
  deferrable initially deferred
  for each row when (
    new.status='active' and new.rent_currency in ('USD','CNY')
    and new.paid_through_date is not null
    and (old.paid_through_date is null or new.paid_through_date>old.paid_through_date)
  )
  execute function private.follow_native_apartment_rent_coverage();

commit;
