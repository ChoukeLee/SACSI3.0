-- Read only. Compare source text, not customer rows or database secrets.
with basis as (
  select name, version, replace(array_to_string(statements, E'\n'), E'\r\n', E'\n') as body
  from supabase_migrations.schema_migrations where version >= '20261101'
)
select version, name,
       encode(sha256(convert_to(btrim(body,E' \n\t\r'),'UTF8')),'hex') as sha256
from basis order by version;
