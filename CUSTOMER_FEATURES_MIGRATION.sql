-- MAXMARKET customer features migration
-- Run in Supabase SQL Editor after the existing schema.sql.

-- Firebase UIDs are strings, not necessarily UUIDs. Keep customer identities
-- in a separate text-keyed table instead of assuming they are auth.users UUIDs.
CREATE TABLE IF NOT EXISTS public.customer_profiles (
  id text PRIMARY KEY, -- Firebase JWT sub / uid
  email text,
  full_name text,
  avatar_url text,
  phone text,
  city text,
  area text,
  latitude double precision,
  longitude double precision,
  location_source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "customers read own customer profile" ON public.customer_profiles;
CREATE POLICY "customers read own customer profile" ON public.customer_profiles
  FOR SELECT TO authenticated USING (id = (auth.jwt() ->> 'sub'));
DROP POLICY IF EXISTS "customers create own customer profile" ON public.customer_profiles;
CREATE POLICY "customers create own customer profile" ON public.customer_profiles
  FOR INSERT TO authenticated WITH CHECK (id = (auth.jwt() ->> 'sub'));
DROP POLICY IF EXISTS "customers update own customer profile" ON public.customer_profiles;
CREATE POLICY "customers update own customer profile" ON public.customer_profiles
  FOR UPDATE TO authenticated USING (id = (auth.jwt() ->> 'sub'))
  WITH CHECK (id = (auth.jwt() ->> 'sub'));
CREATE OR REPLACE FUNCTION public.set_customer_profile_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS customer_profiles_set_updated_at ON public.customer_profiles;
CREATE TRIGGER customer_profiles_set_updated_at BEFORE UPDATE ON public.customer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_customer_profile_updated_at();

CREATE TABLE IF NOT EXISTS public.customer_saved_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id text NOT NULL,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, product_id)
);
CREATE INDEX IF NOT EXISTS customer_saved_products_customer_idx
  ON public.customer_saved_products(customer_id, created_at DESC);
ALTER TABLE public.customer_saved_products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "customers read own saved products" ON public.customer_saved_products;
CREATE POLICY "customers read own saved products" ON public.customer_saved_products
  FOR SELECT TO authenticated USING (customer_id = (auth.jwt() ->> 'sub'));
DROP POLICY IF EXISTS "customers save own products" ON public.customer_saved_products;
CREATE POLICY "customers save own products" ON public.customer_saved_products
  FOR INSERT TO authenticated WITH CHECK (customer_id = (auth.jwt() ->> 'sub'));
DROP POLICY IF EXISTS "customers remove own saved products" ON public.customer_saved_products;
CREATE POLICY "customers remove own saved products" ON public.customer_saved_products
  FOR DELETE TO authenticated USING (customer_id = (auth.jwt() ->> 'sub'));
