begin;

-- This existing private predicate is used exclusively by the Studio save,
-- checkpoint and collaborative project creation RPCs. Keep public author
-- verification and administrative permissions independent of Studio access.
create or replace function lit_private.is_verified_author()
returns boolean language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and (
    exists (select 1 from public.lit_profiles
      where id = (select auth.uid()) and account_role = 'author' and author_verified)
    or (
      exists (select 1 from lit_private.admin_staff where user_id = (select auth.uid()))
      and lit_private.admin_session(auth.uid())
      and not lit_private.admin_blocked(auth.uid(),'account')
    )
  );
$$;

revoke all on function lit_private.is_verified_author() from public, anon, authenticated;

commit;
