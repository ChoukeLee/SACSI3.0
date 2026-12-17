-- Disable the legacy client's public discovery entry point, including old
-- deployments. Keep private role/grant checks and business permissions intact.
begin;
revoke execute on function public.get_my_operator_capabilities() from authenticated;
commit;
