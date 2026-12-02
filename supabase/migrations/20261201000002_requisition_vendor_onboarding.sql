-- ==============================================================================
-- Migration: Monthly Requisition Vendor Onboarding, Item Multi-Assignment & Dispatch
-- Created: 2026-12-01
-- ==============================================================================

-- 1. Extend vendor_profiles for lightweight requisition vendor onboarding
ALTER TABLE public.vendor_profiles
    ADD COLUMN IF NOT EXISTS whatsapp_number TEXT,
    ADD COLUMN IF NOT EXISTS is_requisition_vendor BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_vendor_profiles_org_req_vendor
    ON public.vendor_profiles(organization_id, is_requisition_vendor)
    WHERE is_active = true;

-- 2. Add multi-vendor assignment column on procurement_catalog (mirrors assigned_property_ids)
ALTER TABLE public.procurement_catalog
    ADD COLUMN IF NOT EXISTS assigned_vendor_ids UUID[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_procurement_catalog_assigned_vendors
    ON public.procurement_catalog USING GIN (assigned_vendor_ids);

-- 3. Track vendor-wise monthly requisition dispatches (email + WhatsApp + Excel snapshot)
CREATE TABLE IF NOT EXISTS public.requisition_vendor_dispatches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    vendor_id UUID NOT NULL REFERENCES public.vendor_profiles(id) ON DELETE CASCADE,
    requisition_month SMALLINT NOT NULL,
    requisition_year SMALLINT NOT NULL,
    requisition_ids UUID[] NOT NULL DEFAULT '{}',
    excel_file_url TEXT,
    excel_file_name TEXT,
    email_status TEXT NOT NULL DEFAULT 'pending',
    whatsapp_status TEXT NOT NULL DEFAULT 'pending',
    email_error TEXT,
    whatsapp_error TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    sent_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    sent_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rvd_org_period_vendor
    ON public.requisition_vendor_dispatches(organization_id, requisition_year, requisition_month, vendor_id);

ALTER TABLE public.requisition_vendor_dispatches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rvd_select_policy ON public.requisition_vendor_dispatches;
CREATE POLICY rvd_select_policy ON public.requisition_vendor_dispatches
    FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS rvd_all_policy ON public.requisition_vendor_dispatches;
CREATE POLICY rvd_all_policy ON public.requisition_vendor_dispatches
    FOR ALL USING (auth.role() = 'authenticated');
