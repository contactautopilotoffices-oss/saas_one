-- ==============================================================================
-- Migration: Month-wise Property Monthly Requisition Budgets
-- Created: 2026-12-01
-- Description:
--   Add budget_month and budget_year (default 0 = fallback/all-months template)
--   to property_monthly_requisition_budgets so each site/floor can have
--   month-specific HK & Tissue and Beverage budgets.
-- ==============================================================================

ALTER TABLE public.property_monthly_requisition_budgets
    ADD COLUMN IF NOT EXISTS budget_month SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS budget_year SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE public.property_monthly_requisition_budgets
    DROP CONSTRAINT IF EXISTS unique_org_prop_floor_budget;

ALTER TABLE public.property_monthly_requisition_budgets
    DROP CONSTRAINT IF EXISTS unique_org_prop_floor_period;

ALTER TABLE public.property_monthly_requisition_budgets
    ADD CONSTRAINT unique_org_prop_floor_period
    UNIQUE (organization_id, property_id, floor_tag, budget_year, budget_month);

CREATE INDEX IF NOT EXISTS idx_pmrb_org_period
    ON public.property_monthly_requisition_budgets(organization_id, budget_year, budget_month);
