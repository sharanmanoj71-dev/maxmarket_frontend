-- =====================================================================
-- MAXMARKET Multi-Vendor Payment Verification & Settlement Migration
-- Compatible with Supabase PostgreSQL + Row Level Security (RLS)
-- =====================================================================

-- 1. Extend existing tables cleanly (preserving all existing data)
ALTER TABLE public.vendors ADD COLUMN IF NOT EXISTS upi_id TEXT;
ALTER TABLE public.vendor_requests ADD COLUMN IF NOT EXISTS upi_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS is_multi_vendor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS vendor_release_status TEXT NOT NULL DEFAULT 'released';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_verified INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.app_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.app_settings (key, value)
VALUES
    ('marketplace_upi_id', 'maxmarket.admin@okaxis'),
    ('marketplace_upi_name', 'MAXMARKET Marketplace')
ON CONFLICT (key) DO NOTHING;

-- Backfill any shop missing a UPI ID with the Admin / Marketplace UPI ID
UPDATE public.vendors
SET upi_id = (SELECT value FROM public.app_settings WHERE key = 'marketplace_upi_id')
WHERE upi_id IS NULL OR TRIM(upi_id) = '';

-- 2. Multi-Vendor Sub-Orders (1 Main Order -> N Vendor Orders)
CREATE TABLE IF NOT EXISTS public.vendor_orders (
    id TEXT PRIMARY KEY,
    main_order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    vendor_id TEXT NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
    vendor_name TEXT NOT NULL,
    items_json TEXT NOT NULL,
    subtotal_amount DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    release_status TEXT NOT NULL DEFAULT 'unreleased' CHECK (release_status IN ('unreleased', 'released', 'rejected')),
    order_status TEXT NOT NULL DEFAULT 'Pending',
    released_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vendor_orders_main ON public.vendor_orders (main_order_id);
CREATE INDEX IF NOT EXISTS idx_vendor_orders_vendor ON public.vendor_orders (vendor_id, release_status);

-- 3. Customer UPI Payments Table (Screenshot + UTR pending Admin Verification)
CREATE TABLE IF NOT EXISTS public.payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    customer_id TEXT,
    vendor_id TEXT,
    amount DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    payment_method TEXT NOT NULL DEFAULT 'Online Payment (UPI)',
    upi_id TEXT,
    transaction_id TEXT NOT NULL,
    screenshot_url TEXT NOT NULL,
    payment_status TEXT NOT NULL DEFAULT 'PENDING VERIFICATION' CHECK (payment_status IN ('PENDING VERIFICATION', 'VERIFIED', 'REJECTED')),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_by TEXT,
    verified_at TIMESTAMPTZ,
    rejection_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_tx_active
    ON public.payments (UPPER(transaction_id))
    WHERE payment_status <> 'REJECTED';

-- 4. Manual Vendor Settlements Ledger
CREATE TABLE IF NOT EXISTS public.vendor_settlements (
    id TEXT PRIMARY KEY,
    vendor_id TEXT NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
    vendor_name TEXT NOT NULL,
    vendor_upi_id TEXT,
    vendor_order_id TEXT NOT NULL UNIQUE REFERENCES public.vendor_orders(id) ON DELETE CASCADE,
    main_order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    amount DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    settlement_status TEXT NOT NULL DEFAULT 'Pending' CHECK (settlement_status IN ('Pending', 'Paid')),
    payout_reference TEXT,
    paid_by TEXT,
    paid_at TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vendor_settlements_vendor ON public.vendor_settlements (vendor_id, settlement_status);

-- 5. Enable Row Level Security (RLS) & Scoped Policies
ALTER TABLE public.vendor_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_settlements ENABLE ROW LEVEL SECURITY;

-- Helper: Current authenticated Firebase/Supabase UID & Admin check
-- Customers can read their own payments; never self-verify or mark paid.
DROP POLICY IF EXISTS "customers_read_own_payments" ON public.payments;
CREATE POLICY "customers_read_own_payments" ON public.payments
    FOR SELECT
    USING (customer_id = COALESCE(auth.jwt() ->> 'sub', auth.uid()::text));

DROP POLICY IF EXISTS "customers_submit_own_payments" ON public.payments;
CREATE POLICY "customers_submit_own_payments" ON public.payments
    FOR INSERT
    WITH CHECK (
        customer_id = COALESCE(auth.jwt() ->> 'sub', auth.uid()::text)
        AND payment_status = 'PENDING VERIFICATION'
    );

-- Vendors can only read their own RELEASED vendor_orders (unreleased UPI orders remain hidden until Admin verifies)
DROP POLICY IF EXISTS "vendors_read_own_released_orders" ON public.vendor_orders;
CREATE POLICY "vendors_read_own_released_orders" ON public.vendor_orders
    FOR SELECT
    USING (
        release_status = 'released'
        AND EXISTS (
            SELECT 1 FROM public.vendors v
            WHERE v.id = vendor_orders.vendor_id
              AND (v.owner_user_id = COALESCE(auth.jwt() ->> 'sub', auth.uid()::text)
                   OR LOWER(v.email) = LOWER(COALESCE(auth.jwt() ->> 'email', '')))
        )
    );

-- Vendors can read their own settlement history (Admin performs writes server-side)
DROP POLICY IF EXISTS "vendors_read_own_settlements" ON public.vendor_settlements;
CREATE POLICY "vendors_read_own_settlements" ON public.vendor_settlements
    FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.vendors v
            WHERE v.id = vendor_settlements.vendor_id
              AND (v.owner_user_id = COALESCE(auth.jwt() ->> 'sub', auth.uid()::text)
                   OR LOWER(v.email) = LOWER(COALESCE(auth.jwt() ->> 'email', '')))
        )
    );

-- Enable Supabase Realtime on vendor_orders, payments, and notifications
DO $$
BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.vendor_orders;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
DO $$
BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.payments;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
