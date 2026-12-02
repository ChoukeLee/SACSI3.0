begin;

-- Retain previously confirmed whole-floor leases and bind native proof to a fresh receipt.
do $compatibility$
declare
  basis text:=pg_get_functiondef('private.sacsi11_monthly_rent_basis(public.lease_contracts,date)'::regprocedure);
  trigger_body text:=pg_get_functiondef('private.follow_native_apartment_rent_coverage()'::regprocedure);
  apartment_clause text:=$old$and (u.asset_subtype='apartment' or (u.asset_subtype is null and u.kind='apartment'))$old$;
  proven_audit text:=$old$and a.xmin=pg_current_xact_id_if_assigned()::xid$old$;
begin
  if cardinality(string_to_array(basis,apartment_clause))<>2
    or cardinality(string_to_array(trigger_body,proven_audit))<>2 then
    raise exception 'Unexpected automatic apartment rent schedule definition';
  end if;
  execute replace(basis,apartment_clause,$new$and (
        u.asset_subtype='apartment' or (u.asset_subtype is null and u.kind='apartment')
        or (b.code in ('SACSI7','SACSI11') and c.payment_cycle='monthly' and c.rent_currency='XOF'
          and position('【月付排账】' in coalesce(c.source_reference,''))>0)
      )$new$);
  execute replace(trigger_body,proven_audit,$new$and p.xmin=a.xmin and a.xmin=pg_current_xact_id_if_assigned()::xid
        and a.metadata->>'request_id'=p.request_id::text$new$);
end
$compatibility$;

commit;
