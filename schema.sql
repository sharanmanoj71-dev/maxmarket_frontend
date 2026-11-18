-- ============================================================
-- MAXMARKET - Supabase Database Schema
-- Supabase Project ID: nqpxqhwdvjovcfgunroi
-- Region: Mumbai (ap-south-1)
-- ============================================================
-- Run this file in:
-- Supabase Dashboard -> SQL Editor -> New Query -> Run
--
-- Designed for the MAXMARKET Admin/Catalog frontend.
-- RLS is enabled on every application table.
-- Vendors are owned by auth.uid(), and products are accessible
-- only when their vendor belongs to the logged-in user.
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- PROFILES
-- One profile for every authenticated Supabase user.
-- ------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- CATEGORIES
-- Shared catalog categories. Eleven defaults are inserted below.
-- ------------------------------------------------------------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- VENDORS
-- Every vendor MUST belong to the currently authenticated user.
-- This owner_user_id field is the key part of the RLS design.
-- ------------------------------------------------------------
create table if not exists public.vendors (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  owner_name text,
  phone text,
  email text,
  address text,
  city text,
  description text,
  logo_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists vendors_owner_user_id_idx
  on public.vendors(owner_user_id);

create index if not exists vendors_name_idx
  on public.vendors(name);

-- ------------------------------------------------------------
-- PRODUCTS
-- Products belong to a vendor and category.
-- Vendor ownership is enforced by product RLS policies below.
-- ------------------------------------------------------------
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  category_id uuid not null references public.categories(id),
  name text not null,
  subcategory text,
  description text,
  price numeric(12,2) not null default 0
    check (price >= 0),
  stock_quantity integer not null default 0
    check (stock_quantity >= 0),
  unit text not null default 'piece',
  image_url text,
  status text not null default 'active'
    check (status in ('active', 'inactive', 'out_of_stock')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure products created by earlier schema versions also have an owner.
alter table public.products add column if not exists owner_user_id uuid references auth.users(id) on delete cascade;

update public.products p
set owner_user_id = v.owner_user_id
from public.vendors v
where p.vendor_id = v.id
  and p.owner_user_id is null;

alter table public.products alter column owner_user_id set not null;

create index if not exists products_owner_user_id_idx
  on public.products(owner_user_id);

create index if not exists products_vendor_id_idx
  on public.products(vendor_id);

create index if not exists products_category_id_idx
  on public.products(category_id);

create index if not exists products_status_idx
  on public.products(status);

create index if not exists products_name_idx
  on public.products(name);

-- Remove legacy fields no longer used by MAXMARKET. Existing data is preserved except these deprecated fields.
alter table public.products drop column if exists brand;
alter table public.products drop column if exists sku;
alter table public.products drop column if exists discount_price;

-- Rebuild the search index after removing legacy fields.
drop index if exists public.products_search_idx;

-- Full-text search index for product name, subcategory and description.
create index if not exists products_search_idx
  on public.products using gin (
    to_tsvector(
      'simple',
      coalesce(name, '') || ' ' ||
      coalesce(subcategory, '') || ' ' ||
      coalesce(description, '')
    )
  );

-- ------------------------------------------------------------
-- UPDATED_AT AUTOMATION
-- ------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists categories_set_updated_at on public.categories;
create trigger categories_set_updated_at
before update on public.categories
for each row execute function public.set_updated_at();

drop trigger if exists vendors_set_updated_at on public.vendors;
create trigger vendors_set_updated_at
before update on public.vendors
for each row execute function public.set_updated_at();

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
before update on public.products
for each row execute function public.set_updated_at();

-- ------------------------------------------------------------
-- AUTOMATIC PROFILE CREATION AFTER SIGNUP
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id)
  values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- ------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.vendors enable row level security;
alter table public.products enable row level security;

-- ------------------------------------------------------------
-- PROFILE POLICIES
-- Users can only read, create and update their own profile.
-- ------------------------------------------------------------
drop policy if exists "users read own profile" on public.profiles;
create policy "users read own profile"
on public.profiles
for select
to authenticated
using (id = (select auth.uid()));

drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile"
on public.profiles
for insert
to authenticated
with check (id = (select auth.uid()));

drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile"
on public.profiles
for update
to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

-- ------------------------------------------------------------
-- CATEGORY POLICIES
-- Authenticated catalog users can manage categories.
-- ------------------------------------------------------------
drop policy if exists "authenticated read categories" on public.categories;
create policy "authenticated read categories"
on public.categories
for select
to authenticated
using (true);

drop policy if exists "authenticated insert categories" on public.categories;
create policy "authenticated insert categories"
on public.categories
for insert
to authenticated
with check (true);

drop policy if exists "authenticated update categories" on public.categories;
create policy "authenticated update categories"
on public.categories
for update
to authenticated
using (true)
with check (true);

drop policy if exists "authenticated delete categories" on public.categories;
create policy "authenticated delete categories"
on public.categories
for delete
to authenticated
using (true);

-- ------------------------------------------------------------
-- VENDOR POLICIES
-- CRITICAL: vendor rows can only be accessed by their owner.
-- Insert requires owner_user_id = auth.uid().
-- ------------------------------------------------------------
drop policy if exists "authenticated read vendors" on public.vendors;
create policy "authenticated read vendors"
on public.vendors
for select
to authenticated
using (owner_user_id = (select auth.uid()));

drop policy if exists "authenticated insert vendors" on public.vendors;
create policy "authenticated insert vendors"
on public.vendors
for insert
to authenticated
with check (owner_user_id = (select auth.uid()));

drop policy if exists "authenticated update vendors" on public.vendors;
create policy "authenticated update vendors"
on public.vendors
for update
to authenticated
using (owner_user_id = (select auth.uid()))
with check (owner_user_id = (select auth.uid()));

drop policy if exists "authenticated delete vendors" on public.vendors;
create policy "authenticated delete vendors"
on public.vendors
for delete
to authenticated
using (owner_user_id = (select auth.uid()));

-- ------------------------------------------------------------
-- PRODUCT POLICIES
-- A product is accessible only through a vendor owned by the
-- currently authenticated user.
-- ------------------------------------------------------------
drop policy if exists "authenticated read products" on public.products;
create policy "authenticated read products"
on public.products
for select
to authenticated
using (owner_user_id = (select auth.uid()));

drop policy if exists "authenticated insert products" on public.products;
create policy "authenticated insert products"
on public.products
for insert
to authenticated
with check (
  owner_user_id = (select auth.uid())
  and exists (
    select 1 from public.vendors v
    where v.id = products.vendor_id
      and v.owner_user_id = (select auth.uid())
  )
);

drop policy if exists "authenticated update products" on public.products;
create policy "authenticated update products"
on public.products
for update
to authenticated
using (owner_user_id = (select auth.uid()))
with check (
  owner_user_id = (select auth.uid())
  and exists (
    select 1 from public.vendors v
    where v.id = products.vendor_id
      and v.owner_user_id = (select auth.uid())
  )
);

drop policy if exists "authenticated delete products" on public.products;
create policy "authenticated delete products"
on public.products
for delete
to authenticated
using (owner_user_id = (select auth.uid()));

-- ------------------------------------------------------------
-- VENDOR / SHOP IMAGE STORAGE
insert into storage.buckets (id, name, public)
values ('vendor-images', 'vendor-images', true)
on conflict (id) do update set public = true;

drop policy if exists "authenticated upload vendor images" on storage.objects;
create policy "authenticated upload vendor images"
on storage.objects for insert
to authenticated
with check (bucket_id = 'vendor-images');

drop policy if exists "authenticated update vendor images" on storage.objects;
create policy "authenticated update vendor images"
on storage.objects for update
to authenticated
using (bucket_id = 'vendor-images')
with check (bucket_id = 'vendor-images');

drop policy if exists "authenticated delete vendor images" on storage.objects;
create policy "authenticated delete vendor images"
on storage.objects for delete
to authenticated
using (bucket_id = 'vendor-images');

-- PRODUCT IMAGE STORAGE
-- Public bucket allows product image URLs to be displayed by the
-- catalog. Upload/update/delete operations require authentication.
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "authenticated upload product images" on storage.objects;
create policy "authenticated upload product images"
on storage.objects
for insert
to authenticated
with check (bucket_id = 'product-images');

drop policy if exists "authenticated update product images" on storage.objects;
create policy "authenticated update product images"
on storage.objects
for update
to authenticated
using (bucket_id = 'product-images')
with check (bucket_id = 'product-images');

drop policy if exists "authenticated delete product images" on storage.objects;
create policy "authenticated delete product images"
on storage.objects
for delete
to authenticated
using (bucket_id = 'product-images');

-- ------------------------------------------------------------
-- DEFAULT CATEGORIES (11)
-- ON CONFLICT keeps this script safe to run again.
-- ------------------------------------------------------------
insert into public.categories (name, description) values
  ('Grocery', 'Daily grocery and food items'),
  ('Fruits & Vegetables', 'Fresh fruits and vegetables'),
  ('Dairy', 'Milk, curd, butter, cheese and dairy products'),
  ('Bakery', 'Bread, cakes and bakery products'),
  ('Beverages', 'Water, juices, soft drinks and beverages'),
  ('Personal Care', 'Beauty and personal care'),
  ('Household', 'Cleaning and household products'),
  ('Electronics', 'Electronic accessories and devices'),
  ('Clothing', 'Clothes and fashion items'),
  ('Stationery', 'Books, pens and stationery'),
  ('Other', 'Other local business products')
on conflict (name) do nothing;

-- ------------------------------------------------------------
-- END OF MAXMARKET SCHEMA
-- ------------------------------------------------------------
