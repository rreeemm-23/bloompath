begin;

do $$
begin
  if to_regprocedure('public.bloompath_handle_new_auth_user()') is null then
    raise exception 'BloomPath profile creation function is missing; apply its prerequisite schema migration first.';
  end if;
end
$$;

drop trigger if exists bloompath_on_auth_user_created on auth.users;
create trigger bloompath_on_auth_user_created
after insert on auth.users
for each row execute function public.bloompath_handle_new_auth_user();

commit;
