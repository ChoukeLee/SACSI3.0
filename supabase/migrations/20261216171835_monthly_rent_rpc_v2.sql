-- Retire the three public names used directly by the former desktop package.
-- Rename in place so existing owners, ACLs and request history are preserved.
begin;
alter function public.missing_rent_collection_review_rpc(uuid)
  rename to missing_rent_collection_review_v2_rpc;
alter function public.collect_missing_monthly_rent_rpc(uuid,jsonb,uuid)
  rename to collect_missing_monthly_rent_v2_rpc;
alter function public.missing_rent_collection_status_rpc(uuid)
  rename to missing_rent_collection_status_v2_rpc;

-- PL/pgSQL resolves these two review calls by name. ALTER FUNCTION alone
-- does not update them. Abort the entire rename if the source has drifted.
do $migration$
declare
  definition text := pg_get_functiondef('private.collect_missing_monthly_rent(uuid,jsonb,uuid)'::regprocedure);
  anchor constant text := 'public.missing_rent_collection_review_rpc(';
begin
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 2 then
    raise exception 'missingRentReviewCallDrift';
  end if;
  execute replace(definition,anchor,'public.missing_rent_collection_review_v2_rpc(');
end;
$migration$;
commit;
