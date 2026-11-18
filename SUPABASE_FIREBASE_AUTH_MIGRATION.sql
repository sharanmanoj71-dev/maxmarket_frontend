-- MAXMARKET Firebase Auth compatibility migration (non-destructive)
-- Applied to project nqpxqhwdvjovcfgunroi on 2026-11-11.

create or replace function public.has_app_role(p_role text)
returns boolean language sql stable security definer set search_path = ''
as $function$
  select case
    when coalesce(auth.jwt()->>'app_role', '') = p_role then true
    when coalesce(auth.jwt()->>'sub', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (
        select 1 from public.user_roles ur
        where ur.user_id = (auth.jwt()->>'sub')::uuid
          and ur.role = p_role and ur.approval_status = 'approved'
      )
    else false
  end;
$function$;

alter table public.vendors alter column owner_user_id drop not null;
alter table public.products alter column owner_user_id drop not null;

drop policy if exists "authenticated delete products" on public.products;
drop policy if exists "authenticated insert products" on public.products;
drop policy if exists "authenticated read products" on public.products;
drop policy if exists "authenticated update products" on public.products;
drop policy if exists "products_delete_own" on public.products;
drop policy if exists "products_insert_own" on public.products;
drop policy if exists "products_select_own" on public.products;
drop policy if exists "products_update_own" on public.products;
drop policy if exists "Admins manage products" on public.products;
create policy "Admins manage products" on public.products for all to authenticated
using (public.has_app_role('admin')) with check (public.has_app_role('admin'));

drop policy if exists "authenticated delete vendors" on public.vendors;
drop policy if exists "authenticated insert vendors" on public.vendors;
drop policy if exists "authenticated read vendors" on public.vendors;
drop policy if exists "authenticated update vendors" on public.vendors;
drop policy if exists "vendors_delete_own" on public.vendors;
drop policy if exists "vendors_insert_own" on public.vendors;
drop policy if exists "vendors_select_own" on public.vendors;
drop policy if exists "vendors_update_own" on public.vendors;
drop policy if exists "Admins manage vendors" on public.vendors;
create policy "Admins manage vendors" on public.vendors for all to authenticated
using (public.has_app_role('admin')) with check (public.has_app_role('admin'));

drop policy if exists "Users can read their own role" on public.user_roles;
create policy "Users can read their own role" on public.user_roles for select to authenticated
using (user_id::text = (auth.jwt()->>'sub'));

do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='public.customer_saved_products'::regclass and conname='customer_saved_products_customer_product_key') then
    alter table public.customer_saved_products add constraint customer_saved_products_customer_product_key unique (customer_id, product_id);
  end if;
end $$;

create or replace function public.set_customer_profile_updated_at()
returns trigger language plpgsql set search_path = '' as $$ begin new.updated_at = now(); return new; end; $$;
drop trigger if exists set_customer_profile_updated_at on public.customer_profiles;
create trigger set_customer_profile_updated_at before update on public.customer_profiles
for each row execute function public.set_customer_profile_updated_at();

drop policy if exists "authenticated delete product images" on storage.objects;
drop policy if exists "authenticated delete vendor images" on storage.objects;
drop policy if exists "authenticated update product images" on storage.objects;
drop policy if exists "authenticated update vendor images" on storage.objects;
drop policy if exists "authenticated upload product images" on storage.objects;
drop policy if exists "authenticated upload vendor images" on storage.objects;
drop policy if exists "product_images_delete_own" on storage.objects;
drop policy if exists "product_images_insert_authenticated" on storage.objects;
drop policy if exists "product_images_update_own" on storage.objects;
create policy "MAXMARKET admins upload product images" on storage.objects for insert to authenticated
with check (bucket_id='product-images' and public.has_app_role('admin'));
create policy "MAXMARKET admins update product images" on storage.objects for update to authenticated
using (bucket_id='product-images' and public.has_app_role('admin')) with check (bucket_id='product-images' and public.has_app_role('admin'));
create policy "MAXMARKET admins delete product images" on storage.objects for delete to authenticated
using (bucket_id='product-images' and public.has_app_role('admin'));
create policy "MAXMARKET admins upload vendor images" on storage.objects for insert to authenticated
with check (bucket_id='vendor-images' and public.has_app_role('admin'));
create policy "MAXMARKET admins update vendor images" on storage.objects for update to authenticated
using (bucket_id='vendor-images' and public.has_app_role('admin')) with check (bucket_id='vendor-images' and public.has_app_role('admin'));
create policy "MAXMARKET admins delete vendor images" on storage.objects for delete to authenticated
using (bucket_id='vendor-images' and public.has_app_role('admin'));
