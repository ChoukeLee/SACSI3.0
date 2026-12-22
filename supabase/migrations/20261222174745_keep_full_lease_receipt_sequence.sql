begin;

-- PostgreSQL lpad('100', 2, '0') truncates to '10'. Keep existing
-- references, trigger permissions, prefix selection and locks untouched.
do $receipt$
declare
  body text := pg_get_functiondef('private.assign_lease_payment_reference()'::regprocedure);
  prior text := $old$lpad(v_sequence::text,2,'0')$old$;
  replacement text := $new$lpad(v_sequence::text,greatest(2,length(v_sequence::text)),'0')$new$;
begin
  if length(body)-length(replace(body,prior,''))<>length(prior) then
    raise exception 'LeaseReceiptSequenceDefinitionDrift';
  end if;
  execute replace(body,prior,replacement);
end $receipt$;

commit;
