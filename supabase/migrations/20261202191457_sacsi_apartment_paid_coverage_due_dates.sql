begin;

alter table public.lease_contracts
  add column payment_day_confirmed boolean not null default false;
comment on column public.lease_contracts.payment_day_confirmed is
  'The recorded payment_day is an explicit lease agreement, rather than an imported/default date.';


-- Only the controlled lifecycle action or documented maintenance can mark a
-- date as agreed. Direct legacy edits to unconfirmed days remain harmless.
create function private.protect_lease_payment_day_confirmation()
returns trigger language plpgsql set search_path='' as $$
begin
  if current_user in ('anon','authenticated','service_role') then
    if tg_op='INSERT' then
      if new.payment_day_confirmed then
        raise exception 'leasePaymentDayConfirmationRequiresAction' using errcode='42501';
      end if;
    elsif new.payment_day_confirmed is distinct from old.payment_day_confirmed
      or (new.payment_day_confirmed and new.payment_day is distinct from old.payment_day) then
      raise exception 'leasePaymentDayConfirmationRequiresAction' using errcode='42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function private.protect_lease_payment_day_confirmation()
  from public,anon,authenticated,service_role;
create trigger protect_lease_payment_day_confirmation
  before insert or update of payment_day,payment_day_confirmed on public.lease_contracts
  for each row execute function private.protect_lease_payment_day_confirmation();

create function private.is_sacsi_apartment_lease(p_unit_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.units u join public.buildings b on b.id=u.building_id
    join public.projects p on p.id=b.project_id
    where u.id=p_unit_id and p.code='SACSI'
      and (u.asset_subtype='apartment' or (u.asset_subtype is null and u.kind='apartment'))
  )
$$;
revoke all on function private.is_sacsi_apartment_lease(uuid) from public,anon,authenticated,service_role;

create function private.lease_rent_due_in_cycle(p_start date,p_end date,p_agreed_day integer)
returns date language plpgsql immutable set search_path='' as $$
declare
  month_start date:=date_trunc('month',p_start)::date;
  next_month date:=(month_start+interval '1 month')::date;
  due_on date;
begin
  if p_agreed_day is null then return p_start; end if;
  if p_agreed_day not between 1 and 31 then return null; end if;
  due_on:=month_start+least(p_agreed_day,next_month-month_start)-1;
  if due_on<p_start then
    due_on:=next_month+least(p_agreed_day,(next_month+interval '1 month')::date-next_month)-1;
  end if;
  if due_on>p_end then return null; end if;
  return due_on;
end
$$;
revoke all on function private.lease_rent_due_in_cycle(date,date,integer)
  from public,anon,authenticated,service_role;

-- Reuse the existing contract-cycle and duplicate checks for post-collection billing.
do $period_basis$
declare
  definition text:=pg_get_functiondef('private.sacsi11_monthly_rent_basis(public.lease_contracts,date)'::regprocedure);
  old_due text:=$old$  candidate_due:=month_start+least(c.payment_day,next_month-month_start)-1;
  if candidate_due<period_start then
    candidate_due:=next_month+least(c.payment_day,(next_month+interval '1 month')::date-next_month)-1;
  end if;
  if candidate_due>period_end or (c.expected_end_confirmed and$old$;
  old_note text:=$old$  if c.payment_cycle='monthly' then
    -- Existing generated monthly invoices retain their correction fingerprints.$old$;
begin
  if cardinality(string_to_array(definition,old_due))<>2
    or cardinality(string_to_array(definition,old_note))<>2 then
    raise exception 'Unexpected SACSI apartment billing definition';
  end if;
  definition:=replace(definition,old_due,$new$  candidate_due:=private.lease_rent_due_in_cycle(period_start,period_end,
    case when c.payment_day_confirmed or not private.is_sacsi_apartment_lease(c.unit_id) then c.payment_day end);
  if candidate_due is null or (c.expected_end_confirmed and$new$);
  definition:=replace(definition,old_note,$new$  if private.is_sacsi_apartment_lease(c.unit_id) and not c.payment_day_confirmed then
    period_source:='【已交至排账】下一期首日应缴';
    bill_note:=format('【已交至排账】根据租金已缴至日期 %s，下一期首日 %s 应缴',p_paid_through,due_on);
  elsif c.payment_cycle='monthly' then
    -- Preserve the prior, explicitly agreed schedule's fingerprints.$new$);
  execute definition;
end
$period_basis$;

-- The creation and activation workflow can schedule the whole agreed term. Use
-- the same dated periods and payment-day rules as post-collection billing.
create function private.generate_sacsi_apartment_schedule(c public.lease_contracts,u public.units)
returns integer language plpgsql security invoker set search_path='' as $$
declare
  cycle_months integer:=private.sacsi_apartment_cycle_months(c.payment_cycle);
  cycle_amount numeric;
  first_start date;
  service_start date;
  service_end date;
  next_start date;
  due_on date;
  anniversary integer;
  end_month date;
  count_created integer:=0;
begin
  if cycle_months is null or c.payment_day not between 1 and 31 then raise exception 'invalidLeaseCycle'; end if;
  cycle_amount:=cycle_months*case when c.rent_currency='XOF' then c.monthly_rent_xof else c.monthly_rent_amount end;
  first_start:=greatest(c.start_date+coalesce(c.rent_free_days,0),c.paid_through_date+1);
  service_start:=first_start;
  anniversary:=extract(day from first_start)::integer;
  while service_start<=c.expected_end_date loop
    end_month:=(date_trunc('month',service_start)+make_interval(months=>cycle_months))::date;
    next_start:=end_month+least(anniversary,(end_month+interval '1 month')::date-end_month)-1;
    service_end:=least(next_start-1,c.expected_end_date);
    due_on:=private.lease_rent_due_in_cycle(service_start,service_end,
      case when c.payment_day_confirmed then c.payment_day end);
    if due_on is not null and not private.sacsi_apartment_rent_bill_conflicts(c.id,service_start,service_end,due_on) then
      insert into public.receivables(building_id,unit_id,customer_id,source_type,source_id,category,title,
        due_date,amount_xof,paid_amount_xof,amount_native,paid_amount_native,status,currency,
        service_period_start,service_period_end,service_period_source)
      values(u.building_id,c.unit_id,c.customer_id,'lease_contract',c.id,'lease_rent',
        '长租租金 '||u.unit_no||' '||to_char(service_start,'YYYY-MM'),due_on,
        case when c.rent_currency='XOF' then cycle_amount else 0 end,0,
        case when c.rent_currency<>'XOF' then cycle_amount end,
        case when c.rent_currency<>'XOF' then 0 end,
        case when cycle_amount=0 then 'paid' when due_on<current_date then 'overdue' else 'pending' end,
        c.rent_currency,service_start,service_end,
        case when c.payment_day_confirmed then '【合同排账】按约定付款日' else '【合同排账】计租首日应缴' end);
      count_created:=count_created+1;
    end if;
    service_start:=next_start;
  end loop;
  return count_created;
end
$$;
revoke all on function private.generate_sacsi_apartment_schedule(public.lease_contracts,public.units)
  from public,anon,authenticated,service_role;

do $writers$
declare
  definition text;
  needle text;
begin
  definition:=pg_get_functiondef('private.generate_lease_schedule(uuid)'::regprocedure);
  needle:=$old$  months:=case c.payment_cycle$old$;
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'Unexpected lease schedule definition'; end if;
  execute replace(definition,needle,$new$  if private.is_sacsi_apartment_lease(c.unit_id) then
    return private.generate_sacsi_apartment_schedule(c,u);
  end if;
  months:=case c.payment_cycle$new$);

  definition:=pg_get_functiondef('private.lease_lifecycle(text,jsonb,uuid)'::regprocedure);
  needle:=$old$payment_cycle,payment_day,
      monthly_rent_xof,deposit_amount_xof,deposit_received,rent_free_days,signer_name,status)
    values(u.id,(p_input->>'customerId')::uuid,v_contract_no,start_date,end_date,cycle,pay_day,rent,deposit,$old$;
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'Unexpected lease create definition'; end if;
  execute replace(definition,needle,$new$payment_cycle,payment_day,payment_day_confirmed,
      monthly_rent_xof,deposit_amount_xof,deposit_received,rent_free_days,signer_name,status)
    values(u.id,(p_input->>'customerId')::uuid,v_contract_no,start_date,end_date,cycle,pay_day,
      private.is_sacsi_apartment_lease(u.id) and (p_input->'paymentDayConfirmed' is not distinct from 'true'::jsonb),
      rent,deposit,$new$);

  -- Old external-operator batch confirmations also advance verified coverage.
  definition:=pg_get_functiondef('private.confirm_operator_collection(uuid)'::regprocedure);
  needle:=$old$      update public.lease_contracts set paid_through_date=(row_data->>'paidThroughDate')::date where id=(row_data->>'targetId')::uuid;$old$;
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'Unexpected legacy lease collection definition'; end if;
  execute replace(definition,needle,needle||$new$
      perform private.ensure_sacsi11_monthly_rent_bill((row_data->>'targetId')::uuid)
        where private.is_sacsi_apartment_lease((select unit_id from public.lease_contracts where id=(row_data->>'targetId')::uuid));$new$);
end
$writers$;

-- The narrow correction workflow may retire an untouched invoice generated
-- under the immediately preceding rules. Its amount and exact period must match.
do $old_bill$
declare
  definition text:=pg_get_functiondef('private.correct_lease_rent_period(uuid,jsonb,uuid)'::regprocedure);
  fingerprint text:=$old$and rr.due_date=old_plan.due_on
       and rr.service_period_start=old_plan.period_start and rr.service_period_end=old_plan.period_end
       and rr.service_period_source=old_plan.period_source and rr.notes=old_plan.bill_note$old$;
begin
  if cardinality(string_to_array(definition,fingerprint))<>2 then raise exception 'Unexpected lease bill correction definition'; end if;
  execute replace(definition,fingerprint,$new$and rr.service_period_start=old_plan.period_start and rr.service_period_end=old_plan.period_end
       and (
         (rr.due_date=old_plan.due_on and rr.service_period_source=old_plan.period_source and rr.notes=old_plan.bill_note)
         or (private.is_sacsi_apartment_lease(c.unit_id) and not c.payment_day_confirmed
           and rr.due_date=private.lease_rent_due_in_cycle(old_plan.period_start,old_plan.period_end,c.payment_day)
           and case when c.payment_cycle='monthly' then
             rr.service_period_source='【月付排账】依据已确认付款日和连续缴租覆盖'
             and rr.notes=format('【月付排账】根据租金已缴至日期 %s 和每月 %s 日付款生成',c.paid_through_date,c.payment_day)
           else
             rr.service_period_source='【周期排账】依据租约付款周期、付款日和连续缴租覆盖'
             and rr.notes=format('【周期排账】根据租金已缴至日期 %s、%s 个月付款周期和每月 %s 日付款生成',
               c.paid_through_date,private.sacsi_apartment_cycle_months(c.payment_cycle),c.payment_day)
           end)
       )$new$);
end
$old_bill$;

notify pgrst,'reload schema';
commit;
