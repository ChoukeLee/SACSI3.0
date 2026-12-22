-- Function inventory for the two application schemas. Include only the exact
-- eight reviewed archives when disabled for all Data API roles, in a separate count.
with f as (
  select n.nspname as ns, p.proname as name, oidvectortypes(p.proargtypes) as args,
    pg_get_function_result(p.oid) as result, p.prosecdef as definer,p.provolatile as volatility,
    array_to_string(p.proconfig,',') as settings,
    has_function_privilege('authenticated',p.oid,'execute') as emp,
    has_function_privilege('anon',p.oid,'execute') as anon,
    has_function_privilege('service_role',p.oid,'execute') as service,
    encode(sha256(convert_to(regexp_replace(replace(p.prosrc,chr(13),''),'[[:space:]]+',' ','g'),'utf8')),'hex') as digest
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private') and p.prokind='f'
    and not exists (select from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
), checked as (
  select f.*,ns='private' and name='retired_once_'||left(digest,16) and not (emp or anon or service) and digest in (
    'b46583be717965a2b67b3654ba368b6dd5b971e42c8707e1cffdf4ada254d4d8',
    'b706e65ac60f0d0c0ad2e6caf9979c1aec08de92918ea7fda5d8251f2b477115',
    '22ff618cd70060bd63fb817ba2d4070087ad45122cfcad812dfd2e11cfcd3fb4',
    'a87ae9cdce9276cf441415d7560ce48c76b0bbae66e364e0f819ca57e6f9b7a2',
    '6af6570d8061572a6ee603ad2143444c2e350777bc1232299f226b4f7e88e8db',
    '6998201e173d4145c5e2d1a5898d35cc8515fc5fb060753cf2910b374fc81525',
    '5122224e541906634c558d9639462bb2c74b6e31d43b6b1d6592e60ce84d90d9',
    '7687981c32cd2ffb64b3339953e10b0dfc90e4240633de96eed6f6d11e8da95e'
  ) as archived from f
)
select count(*) filter(where archived)::int as archived,
 count(*) filter(where not archived)::int as active,
 encode(sha256(convert_to(string_agg(jsonb_build_array(ns,name,args,result,definer,volatility,settings,emp,anon,digest)::text,
   chr(10) order by ns collate "C",name collate "C",args collate "C") filter(where not archived),'utf8')),'hex') as fingerprint
from checked;
