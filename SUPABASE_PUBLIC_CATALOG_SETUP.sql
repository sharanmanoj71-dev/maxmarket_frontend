-- MAXMARKET public storefront catalog access
-- Run this in Supabase SQL Editor only if the main website reports that it
-- cannot load products. These policies expose only active product rows and
-- the category/vendor rows needed for public product cards.
-- Do NOT put a service_role key in frontend JavaScript.

alter table public.products enable row level security;
alter table public.categories enable row level security;
alter table public.vendors enable row level security;

 drop policy if exists "Public can read active storefront products" on public.products;
 create policy "Public can read active storefront products"
 on public.products for select to anon, authenticated
 using (status = 'active');

 drop policy if exists "Public can read storefront categories" on public.categories;
 create policy "Public can read storefront categories"
 on public.categories for select to anon, authenticated
 using (true);

 drop policy if exists "Public can read storefront vendors" on public.vendors;
 create policy "Public can read storefront vendors"
 on public.vendors for select to anon, authenticated
 using (true);
