-- Configurable Employee Reimbursements (Excel-like claims, line-by-line manager review, accounts payout)

CREATE TABLE IF NOT EXISTS reimbursement_settings (
    organization_id      UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    categories           JSONB NOT NULL DEFAULT '["Travel","Food","Stay","Laundry","Site Purchase","Misc"]'::jsonb,
    payment_modes        JSONB NOT NULL DEFAULT '["UPI","Card","Cash"]'::jsonb,
    bill_required_above  NUMERIC(12,2) NOT NULL DEFAULT 0,
    allow_custom_columns BOOLEAN NOT NULL DEFAULT TRUE,
    cost_mappings        JSONB NOT NULL DEFAULT '[]'::jsonb,
    columns              JSONB NOT NULL DEFAULT '[
        {"key":"expense_date","label":"Date","type":"date","enabled":true,"required":true,"system":true},
        {"key":"category","label":"Category","type":"select","enabled":true,"required":true,"system":true},
        {"key":"description","label":"Description","type":"text","enabled":true,"required":true,"system":true},
        {"key":"property_name","label":"Property / Site","type":"text","enabled":true,"required":false,"system":true},
        {"key":"payment_mode","label":"Payment Mode","type":"select","enabled":true,"required":true,"system":true},
        {"key":"amount","label":"Amount (Rs.)","type":"number","enabled":true,"required":true,"system":true},
        {"key":"bill","label":"Bill / Proof","type":"file","enabled":true,"required":false,"system":true}
    ]'::jsonb,
    updated_by           UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reimbursement_claims (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    claim_number    TEXT NOT NULL,
    title           TEXT NOT NULL,
    employee_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    manager_id      UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    custom_columns  JSONB NOT NULL DEFAULT '[]'::jsonb,
    status          TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'paid')),
    total_claimed   NUMERIC(12,2) NOT NULL DEFAULT 0,
    total_approved  NUMERIC(12,2) NOT NULL DEFAULT 0,
    submitted_at    TIMESTAMPTZ,
    reviewed_at     TIMESTAMPTZ,
    paid_at         TIMESTAMPTZ,
    paid_by         UUID REFERENCES users(id) ON DELETE SET NULL,
    utr_number      TEXT,
    payment_date    DATE,
    accounts_note   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, claim_number)
);

CREATE TABLE IF NOT EXISTS reimbursement_items (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_id        UUID NOT NULL REFERENCES reimbursement_claims(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    row_order       INT NOT NULL DEFAULT 0,
    expense_date    DATE NOT NULL,
    category        TEXT NOT NULL DEFAULT 'Misc',
    description     TEXT NOT NULL,
    property_name   TEXT,
    payment_mode    TEXT NOT NULL DEFAULT 'UPI',
    amount          NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    bill_url        TEXT,
    bill_name       TEXT,
    bill_hash       TEXT,
    ai_check        JSONB,
    cost_center     TEXT,
    gl_code         TEXT,
    custom_fields   JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'bill_requested', 'rejected', 'paid')),
    manager_note    TEXT,
    reviewed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reimb_claims_org_emp ON reimbursement_claims (organization_id, employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reimb_claims_org_mgr ON reimbursement_claims (organization_id, manager_id, status);
CREATE INDEX IF NOT EXISTS idx_reimb_items_claim ON reimbursement_items (claim_id, row_order);

-- Idempotent column additions in case tables were created before AI check / cost mapping
ALTER TABLE reimbursement_settings ADD COLUMN IF NOT EXISTS cost_mappings JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reimbursement_items ADD COLUMN IF NOT EXISTS bill_hash TEXT;
ALTER TABLE reimbursement_items ADD COLUMN IF NOT EXISTS ai_check JSONB;
ALTER TABLE reimbursement_items ADD COLUMN IF NOT EXISTS cost_center TEXT;
ALTER TABLE reimbursement_items ADD COLUMN IF NOT EXISTS gl_code TEXT;

CREATE INDEX IF NOT EXISTS idx_reimb_items_bill_hash ON reimbursement_items (organization_id, bill_hash) WHERE bill_hash IS NOT NULL;

ALTER TABLE reimbursement_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE reimbursement_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE reimbursement_items ENABLE ROW LEVEL SECURITY;
