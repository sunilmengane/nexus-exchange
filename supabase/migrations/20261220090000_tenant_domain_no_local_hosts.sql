-- C7-09 (OQ-73, review M5) · rule 15 · A card payment's return URL must be on one of the tenant's
-- verified domains. A real tenant must therefore never hold a loopback, ".localhost" or IP-literal
-- host name (it would let a return URL point at the customer's own machine or an internal address).
-- Demo tenants (tenancy.tenant.is_demo, the local seed's "nexus" tenant) may: local development
-- resolves tenants from localhost and nexus.localhost. The API has no domain-creation code yet (S3
-- is platform work), so the rule lives in the table where every future path meets it.
create or replace function tenancy.tenant_domain_host_check() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if (new.hostname = 'localhost'
      or new.hostname like '%.localhost'
      or new.hostname ~ '^[0-9.]+$')
     and not coalesce((select t.is_demo from tenancy.tenant t where t.id = new.tenant_id), false) then
    raise exception 'host name % is not allowed for a tenant domain', new.hostname
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function tenancy.tenant_domain_host_check() from public, anon, authenticated;

create trigger tenant_domain_host_check before insert or update of hostname, tenant_id
  on tenancy.tenant_domain for each row execute function tenancy.tenant_domain_host_check();
