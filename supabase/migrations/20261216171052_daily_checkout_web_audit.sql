-- Reuse the same actor-bound booking transaction, snapshot locks and audit.
-- No new grants. A web request may only shorten a fixed stay at its original
-- discount. Legacy requests retain their original source and version checks.
begin;
do $migration$
declare
  definition text;
  anchor text;
begin
  definition := pg_get_functiondef('private.booking_operation_allowed(jsonb)'::regprocedure);
  anchor := $old$when 'correct_checkout' then public.booking_checkout_correction_protocol_version()=1 and public.has_app_role('admin')$old$;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'checkoutWebPermissionDrift';
  end if;
  -- The browser path uses a deployment-bound version. Keep the role, action
  -- grant and unit scope checks for both channels.
  execute replace(definition,anchor,$new$when 'correct_checkout' then
    (q->>'inputSource'='web' or public.booking_checkout_correction_protocol_version()=1)
    and public.has_app_role('admin')$new$);

  definition := pg_get_functiondef('private.preview_checkout_correction(jsonb)'::regprocedure);
  anchor := $old$q->>'inputSource' not in ('natural_language','excel_screenshot')$old$;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'checkoutWebSourceDrift';
  end if;
  definition := replace(definition,anchor,$new$q->>'inputSource' not in ('natural_language','excel_screenshot','web')$new$);
  anchor := $old$discount:=(q->>'discountAmountXof')::numeric;$old$;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'checkoutWebDiscountDrift';
  end if;
  execute replace(definition,anchor,anchor||$new$
  if q->>'inputSource'='web' and (
    q ? 'finalAmountXof' or b.checkout_mode is distinct from 'fixed'
    or b.settlement_adjustment_amount_xof is distinct from 0
    or discount is distinct from b.manual_discount_amount_xof
  ) then raise exception 'operationChanged'; end if;$new$);

  definition := pg_get_functiondef('private.booking_operation(text,jsonb,uuid,jsonb,timestamptz,text,uuid)'::regprocedure);
  anchor := $old$if p_mode='create' then$old$;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'checkoutWebDeploymentDrift';
  end if;
  definition := replace(definition,anchor,anchor||$new$
   if (coalesce(p_request->>'inputSource','')='web') <>
      starts_with(coalesce(p_deployment,''),'web-checkout-v1:')
      or (p_request->>'inputSource'='web' and p_request->>'operation' is distinct from 'correct_checkout')
   then raise exception 'operationInvalidRequest'; end if;
   -- The existing function compares this snapshot to the live state on create
   -- and again on confirm. Its post-write verification must allow equal dates.
   if p_request->>'inputSource'='web'
      and p_request->>'actualCheckOut' >= p_snapshot#>>'{plan,actualCheckOutBefore}'
   then raise exception 'operationChanged'; end if;$new$);
  anchor := $old$actor:=jsonb_build_object('channel','external_codex',$old$;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'checkoutWebAuditDrift';
  end if;
  execute replace(definition,anchor,$new$actor:=jsonb_build_object('channel',
    case when q->>'operation'='correct_checkout' and q->>'inputSource'='web'
         then 'sacsi_web' else 'external_codex' end,$new$);
end;
$migration$;
commit;
