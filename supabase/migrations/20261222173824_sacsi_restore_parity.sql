begin;
set local lock_timeout='5s';

-- The live lease receipt fix predates the rebuild manifest. Never rewrite a
-- changed function or a historical payment. Accept exactly the two known states.
do $guard$
declare
  item record;
  body text;
  actual text;
begin
  for item in select * from (values
    ('private.confirm_operator_collection(uuid)'::regprocedure,
     'b3e10530331591b20292fc60b725e32fc864253e4b5b5149615f11b314156a6f',
     '5d994615b3d6fa21cdc05c558690c9bcbd0980a9d5f4b805e7a5ddaec6899f22'),
    ('private.verify_operator_collection(private.operator_collection_batches)'::regprocedure,
     '140e4e3df9ae31c58e2f23fd5ae02c5762f949014376a521a8383cc11146106e',
     '25913403d6fa0c9cf5c9837439c208c77614c701e8e62db62be30b283d57087a')
  ) as f(fn,prior,expected) loop
    select encode(sha256(convert_to(regexp_replace(replace(prosrc,chr(13),''),'[[:space:]]+',' ','g'),'utf8')),'hex')
    into strict actual from pg_proc where oid=item.fn;
    if actual=item.expected then continue; end if;
    if actual<>item.prior then raise exception 'Unreviewed receipt function %',item.fn; end if;
    body:=pg_get_functiondef(item.fn);
    body:=replace(body,'exchange_rate_to_xof,receipt_no,payment_method,request_id,request_kind,notes)',
      'exchange_rate_to_xof,receipt_no,external_receipt_no,payment_method,request_id,request_kind,notes)');
    body:=replace(body,$old$'XOF',1,nullif(btrim(row_data->>'receiptNo'),''),row_data->>'paymentMethod',child$old$,
      $new$'XOF',1,case when row_data->>'domain'='lease' then null else nullif(btrim(row_data->>'receiptNo'),'') end,case when row_data->>'domain'='lease' then nullif(btrim(row_data->>'receiptNo'),'') else null end,row_data->>'paymentMethod',child$new$);
    body:=replace(body,$old$p.receipt_no is distinct from nullif(btrim(row_data->>'receiptNo'),'')$old$,
      $new$(case when row_data->>'domain'='lease' then p.external_receipt_no else p.receipt_no end) is distinct from nullif(btrim(row_data->>'receiptNo'),'')$new$);
    execute body;
    select encode(sha256(convert_to(regexp_replace(replace(prosrc,chr(13),''),'[[:space:]]+',' ','g'),'utf8')),'hex')
    into strict actual from pg_proc where oid=item.fn;
    if actual<>item.expected then raise exception 'Receipt upgrade mismatch %',item.fn; end if;
  end loop;
end;
$guard$;

-- Quarantine the exact eight historical one-off routines. No customer names,
-- amounts or source bodies enter the repository. Private archives remain in DR.
do $retire$
declare
  f record;
  n int:=0;
begin
  for f in select * from (
    select p.oid,p.oid::regprocedure as fn,
      encode(sha256(convert_to(regexp_replace(replace(p.prosrc,chr(13),''),'[[:space:]]+',' ','g'),'utf8')),'hex') as digest
    from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.prosecdef
  ) r where digest in (
    'b46583be717965a2b67b3654ba368b6dd5b971e42c8707e1cffdf4ada254d4d8',
    'b706e65ac60f0d0c0ad2e6caf9979c1aec08de92918ea7fda5d8251f2b477115',
    '22ff618cd70060bd63fb817ba2d4070087ad45122cfcad812dfd2e11cfcd3fb4',
    'a87ae9cdce9276cf441415d7560ce48c76b0bbae66e364e0f819ca57e6f9b7a2',
    '6af6570d8061572a6ee603ad2143444c2e350777bc1232299f226b4f7e88e8db',
    '6998201e173d4145c5e2d1a5898d35cc8515fc5fb060753cf2910b374fc81525',
    '5122224e541906634c558d9639462bb2c74b6e31d43b6b1d6592e60ce84d90d9',
    '7687981c32cd2ffb64b3339953e10b0dfc90e4240633de96eed6f6d11e8da95e'
  ) loop
    if exists(select from pg_depend where refclassid='pg_proc'::regclass and refobjid=f.oid) then
      raise exception 'Retired function has dependents';
    end if;
    execute format('revoke all privileges on function %s from public,anon,authenticated,service_role',f.fn);
    execute format('alter function %s set schema private',f.fn);
    execute format('alter function %s rename to %I',f.oid::regprocedure,'retired_once_'||left(f.digest,16));
    if has_function_privilege('authenticated',f.oid,'execute') or has_function_privilege('anon',f.oid,'execute')
      or has_function_privilege('service_role',f.oid,'execute') then raise exception 'Routine not retired'; end if;
    n:=n+1;
  end loop;
  if n not in (0,8) then raise exception 'Unexpected one-off set'; end if;
end;
$retire$;
commit;
