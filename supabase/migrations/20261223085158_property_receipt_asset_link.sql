begin;
create table private.property_receipt_link_requests (
 request_id uuid primary key,actor_id uuid not null references auth.users(id),payment_id uuid not null references public.payments(id),
 input jsonb not null,result jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table private.property_receipt_link_requests enable row level security;
revoke all on private.property_receipt_link_requests from public,anon,authenticated,service_role;
create function public.property_receipt_link_review_rpc(p_payment_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare state jsonb;
begin
 if auth.uid() is null or (auth.jwt()->>'role') is distinct from 'authenticated' or public.has_app_role('admin') is not true then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 -- Only explicitly unassigned manual income, never a receipt from a hidden room.
 select jsonb_build_object('payment',to_jsonb(p),'ledger',to_jsonb(l)) into state from public.payments p
 join public.ledger_entries l on l.id=p.source_id and l.payment_id=p.id
 where p.id=p_payment_id and p.unit_id is null and l.unit_id is null and l.building_id is null
  and p.source_type='manual' and l.direction='income' and l.category='property_fee'
  and p.currency='XOF' and p.exchange_rate_to_xof=1 and p.amount=l.amount_xof and p.amount>0
  and (select count(*) from public.ledger_entries where payment_id=p.id)=1;
 if state is null then raise exception 'propertyReceiptLinkUnavailable'; end if;
 return jsonb_build_object('token',md5(state::text),'state',state);
end $$;
create function public.link_property_receipt_asset_rpc(p_payment_id uuid,p_input jsonb,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();prior private.property_receipt_link_requests%rowtype;before_state jsonb;result jsonb;
 p public.payments%rowtype;l public.ledger_entries%rowtype;b public.buildings%rowtype;u public.units%rowtype;project_id_in uuid;note text;
begin
 if actor is null or (auth.jwt()->>'role') is distinct from 'authenticated' or public.has_app_role('admin') is not true then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 if p_request_id is null or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>5000
  or exists(select from jsonb_object_keys(p_input) k where k not in('expectedToken','projectId','buildingCode','buildingName','unitNo','reason','inputSource','externalReceiptNo'))
  or coalesce(p_input->>'expectedToken','') !~ '^[0-9a-f]{32}$'
  or coalesce(p_input->>'buildingCode','') !~ '^SACSI[0-9]{1,3}$'
  or length(btrim(coalesce(p_input->>'buildingName',''))) not between 2 and 100
  or coalesce(p_input->>'unitNo','') !~ '^[A-Z][0-9]{1,4}$'
  or length(btrim(coalesce(p_input->>'reason',''))) not between 10 and 500
  or p_input->>'inputSource' is distinct from 'excel_screenshot'
 then raise exception 'invalidPropertyReceiptLink'; end if;
 project_id_in:=(p_input->>'projectId')::uuid;
 if not exists(select from public.projects where id=project_id_in and code='SACSI' and public.can_access_project(id)) then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended('property-receipt-link:'||p_request_id,0));
 select * into prior from private.property_receipt_link_requests where request_id=p_request_id;
 if found then
  if prior.actor_id<>actor or prior.payment_id<>p_payment_id or prior.input is distinct from p_input then raise exception 'requestIdConflict'; end if;
  return prior.result||jsonb_build_object('idempotent',true);
 end if;
 select * into strict p from public.payments where id=p_payment_id for update;
 select * into strict l from public.ledger_entries where id=p.source_id and payment_id=p.id for update;
 before_state:=public.property_receipt_link_review_rpc(p.id);
 if before_state->>'token' is distinct from p_input->>'expectedToken' then raise exception 'propertyReceiptLinkChanged'; end if;
 if p.external_receipt_no is distinct from p_input->>'externalReceiptNo' then raise exception 'propertyReceiptLinkPaperMismatch'; end if;
 perform pg_advisory_xact_lock(hashtextextended('receipt-building:'||(p_input->>'buildingCode'),0));
 select * into b from public.buildings where code=p_input->>'buildingCode';
 if found then
  if b.project_id<>project_id_in or b.display_name<>btrim(p_input->>'buildingName') or public.can_access_building(b.id) is not true then raise exception 'propertyReceiptBuildingConflict'; end if;
 else
  insert into public.buildings(project_id,code,display_name) values(project_id_in,p_input->>'buildingCode',btrim(p_input->>'buildingName')) returning * into b;
 end if;
 note:='【物业费收据建档】'||btrim(p_input->>'reason')||'；未提供楼层、面积、住用、租售资料，均待核；仅关联已有实收，不重复记款或推定应收核销。';
 select * into u from public.units where building_id=b.id and unit_no=p_input->>'unitNo';
 if not found then
  insert into public.units(building_id,code,unit_no,floor_label,kind,status,construction_status,occupancy_verified,notes)
  values(b.id,b.code||'-'||(p_input->>'unitNo'),p_input->>'unitNo','待核','apartment','available','unverified',false,note) returning * into u;
 else
  if public.can_access_unit(u.id) is not true then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 end if;
 update public.payments set unit_id=u.id,notes=concat_ws(E'\n',nullif(notes,''),'【房源关联已完成】'||b.display_name||' '||u.unit_no||'；'||note||'；请求'||p_request_id) where id=p.id;
 update public.ledger_entries set building_id=b.id,unit_id=u.id,description=concat_ws(E'\n',nullif(description,''),'【房源关联已完成】'||b.display_name||' '||u.unit_no||'；请求'||p_request_id) where id=l.id;
 if (select to_jsonb(live)-array['unit_id','notes'] from public.payments live where id=p.id) is distinct from (to_jsonb(p)-array['unit_id','notes'])
  or (select to_jsonb(live)-array['unit_id','building_id','description'] from public.ledger_entries live where id=l.id) is distinct from (to_jsonb(l)-array['unit_id','building_id','description'])
 then raise exception 'propertyReceiptUnexpectedFinancialChange'; end if;
 result:=jsonb_build_object('status','completed','requestId',p_request_id,'actorId',actor,'paymentId',p.id,'ledgerId',l.id,'buildingId',b.id,'unitId',u.id,'amountXof',p.amount,'cashAddedXof',0,'occupancyVerified',false,'idempotent',false);
 insert into public.audit_logs(actor_id,actor_email,actor_role,action,entity_type,entity_id,before_data,after_data,metadata)
 values(actor,auth.jwt()->>'email',public.current_user_role(),'link_property_receipt','payment',p.id,before_state,
 jsonb_build_object('payment',(select to_jsonb(x) from public.payments x where id=p.id),'ledger',(select to_jsonb(x) from public.ledger_entries x where id=l.id),'unit',to_jsonb(u),'building',to_jsonb(b)),jsonb_build_object('request_id',p_request_id,'input',p_input,'result',result));
 insert into private.property_receipt_link_requests values(p_request_id,actor,p.id,p_input,result,clock_timestamp());return result;
end $$;
create function public.property_receipt_link_status_rpc(p_request_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare prior private.property_receipt_link_requests%rowtype;
begin
 if auth.uid() is null or public.has_app_role('admin') is not true then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 select * into prior from private.property_receipt_link_requests where request_id=p_request_id;
 if not found then return jsonb_build_object('status','not_found','requestId',p_request_id); end if;
 if prior.actor_id<>auth.uid() or not public.can_access_unit((prior.result->>'unitId')::uuid) then raise exception 'propertyReceiptLinkDenied' using errcode='42501'; end if;
 return prior.result||jsonb_build_object('input',prior.input,'currentPayment',(select to_jsonb(p) from public.payments p where id=prior.payment_id),'currentLedger',(select to_jsonb(l) from public.ledger_entries l where id=(prior.result->>'ledgerId')::uuid));
end $$;
revoke all on function public.property_receipt_link_review_rpc(uuid),public.link_property_receipt_asset_rpc(uuid,jsonb,uuid),public.property_receipt_link_status_rpc(uuid) from public,anon,service_role;
grant execute on function public.property_receipt_link_review_rpc(uuid),public.link_property_receipt_asset_rpc(uuid,jsonb,uuid),public.property_receipt_link_status_rpc(uuid) to authenticated;
commit;
