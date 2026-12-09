/**
 * Per-property Visitor Management settings, limited by an organisation floor.
 *
 * Storage (no new table): property_features row with feature_key 'visitor_management'
 * (settings jsonb), and vms_face_settings.vms_policy (org floor). With no row, the
 * defaults reproduce today's behaviour exactly: walk-in + kiosk, no OTP, optional
 * photo, no approval gate, no face, no ID check.
 *
 * Every rule here is enforced on the server by the VMS routes, never only in the UI.
 */
import { z } from 'zod';

export const FEATURE_KEY = 'visitor_management';

export const ID_METHODS = ['aadhaar_secure_qr', 'driving_licence', 'pan', 'passport', 'voter_id', 'company_id', 'other'] as const;
export type IdMethod = typeof ID_METHODS[number];

const categorySchema = z.object({
    key: z.string().trim().min(1).max(30).regex(/^[a-z0-9_]+$/),
    label: z.string().trim().min(1).max(40),
    host_approval: z.boolean().default(false),
    security_approval: z.boolean().default(false),
    id_required: z.boolean().default(false),
});

export const propertySettingsSchema = z.object({
    mode: z.enum(['SIMPLE', 'SMART', 'HYBRID']).default('SIMPLE'),
    journeys: z.object({
        walk_in: z.boolean().default(true),
        pre_registration: z.boolean().default(false),
        qr_pass: z.boolean().default(true),
        kiosk_self_checkin: z.boolean().default(true),
        returning_lookup: z.boolean().default(true),
    }).default({ walk_in: true, pre_registration: false, qr_pass: true, kiosk_self_checkin: true, returning_lookup: true }),
    otp: z.object({
        when: z.enum(['never', 'new_visitors', 'every_visit']).default('never'),
        channels: z.array(z.enum(['whatsapp', 'email'])).min(1).default(['whatsapp', 'email']),
    }).default({ when: 'never', channels: ['whatsapp', 'email'] }),
    photo: z.enum(['off', 'optional', 'required']).default('optional'),
    id_verification: z.object({
        mode: z.enum(['off', 'optional', 'required_by_category', 'required']).default('off'),
        methods: z.array(z.enum(ID_METHODS)).min(1).default([...ID_METHODS]),
    }).default({ mode: 'off', methods: [...ID_METHODS] }),
    face: z.object({
        recognition: z.boolean().default(false),
        enrollment: z.boolean().default(false),
    }).default({ recognition: false, enrollment: false }),
    approval: z.object({
        host: z.enum(['off', 'required', 'by_category']).default('off'),
        security: z.enum(['off', 'required', 'by_category']).default('off'),
        pre_registration: z.enum(['auto', 'host']).default('host'),
        timeout_min: z.number().int().min(1).max(240).default(15),
    }).default({ host: 'off', security: 'off', pre_registration: 'host', timeout_min: 15 }),
    categories: z.array(categorySchema).min(1).max(20).default([
        { key: 'visitor', label: 'Visitor', host_approval: false, security_approval: false, id_required: false },
        { key: 'vendor', label: 'Vendor', host_approval: false, security_approval: false, id_required: false },
        { key: 'delivery', label: 'Delivery', host_approval: false, security_approval: false, id_required: false },
        { key: 'other', label: 'Other', host_approval: false, security_approval: false, id_required: false },
    ]),
    timing: z.object({
        invite_expiry_hours: z.number().int().min(1).max(24 * 30).default(72),
        early_minutes: z.number().int().min(0).max(24 * 60).default(120),
        late_minutes: z.number().int().min(0).max(24 * 60).default(240),
        max_visit_hours: z.number().int().min(1).max(72).default(12),
    }).default({ invite_expiry_hours: 72, early_minutes: 120, late_minutes: 240, max_visit_hours: 12 }),
    kiosk: z.object({
        // When true, the public kiosk only works on tablets paired from Kiosk devices.
        require_pairing: z.boolean().default(false),
    }).default({ require_pairing: false }),
    data: z.object({
        retention_months: z.number().int().min(1).max(84).default(12),
        cross_property_lookup: z.boolean().default(true),
    }).default({ retention_months: 12, cross_property_lookup: true }),
});
export type PropertyVmsSettings = z.infer<typeof propertySettingsSchema>;

export const orgPolicySchema = z.object({
    face_allowed: z.boolean().default(true),
    aadhaar_qr_allowed: z.boolean().default(true),
    max_retention_months: z.number().int().min(1).max(84).default(24),
    cross_property_lookup_allowed: z.boolean().default(true),
});
export type OrgVmsPolicy = z.infer<typeof orgPolicySchema>;

export const DEFAULT_SETTINGS: PropertyVmsSettings = propertySettingsSchema.parse({});
export const DEFAULT_POLICY: OrgVmsPolicy = orgPolicySchema.parse({});

/** Parse stored JSON leniently: bad or missing parts fall back to defaults. */
export function readSettings(raw: unknown): PropertyVmsSettings {
    const parsed = propertySettingsSchema.safeParse(raw ?? {});
    if (parsed.success) return parsed.data;
    // Keep any valid top-level groups, default the rest.
    const out: Record<string, unknown> = {};
    if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            const one = propertySettingsSchema.safeParse({ [k]: v });
            if (one.success) out[k] = v;
        }
    }
    return propertySettingsSchema.parse(out);
}

export function readPolicy(raw: unknown): OrgVmsPolicy {
    const parsed = orgPolicySchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : DEFAULT_POLICY;
}

/**
 * Apply the org floor: what the org does not allow is switched off, retention is
 * capped. Returns the effective settings plus a list of what the floor changed,
 * so the settings screen can say why.
 */
export function applyPolicy(settings: PropertyVmsSettings, policy: OrgVmsPolicy): { settings: PropertyVmsSettings; limited: string[] } {
    const s: PropertyVmsSettings = structuredClone(settings);
    const limited: string[] = [];
    if (!policy.face_allowed && (s.face.recognition || s.face.enrollment || s.mode !== 'SIMPLE')) {
        s.face = { recognition: false, enrollment: false };
        s.mode = 'SIMPLE';
        limited.push('Face recognition is not allowed by your organisation.');
    }
    if (!policy.aadhaar_qr_allowed && s.id_verification.methods.includes('aadhaar_secure_qr')) {
        s.id_verification.methods = s.id_verification.methods.filter(m => m !== 'aadhaar_secure_qr');
        if (!s.id_verification.methods.length) s.id_verification.methods = ['other'];
        limited.push('Aadhaar QR is not allowed by your organisation.');
    }
    if (s.data.retention_months > policy.max_retention_months) {
        s.data.retention_months = policy.max_retention_months;
        limited.push(`Retention is capped at ${policy.max_retention_months} months by your organisation.`);
    }
    if (!policy.cross_property_lookup_allowed && s.data.cross_property_lookup) {
        s.data.cross_property_lookup = false;
        limited.push('Cross-property lookup is not allowed by your organisation.');
    }
    // SIMPLE mode means no face, whatever the toggles say.
    if (s.mode === 'SIMPLE') s.face = { recognition: false, enrollment: false };
    return { settings: s, limited };
}

export function categoryRule(s: PropertyVmsSettings, key: string | null | undefined) {
    return s.categories.find(c => c.key === key) ?? null;
}

/** Does this walk-in/arrival need host approval, security approval, an ID check? */
export function requirementsFor(s: PropertyVmsSettings, category: string | null | undefined, opts: { preApproved?: boolean } = {}) {
    const cat = categoryRule(s, category);
    const host = !opts.preApproved && (s.approval.host === 'required' || (s.approval.host === 'by_category' && !!cat?.host_approval));
    const security = s.approval.security === 'required' || (s.approval.security === 'by_category' && !!cat?.security_approval);
    const id = s.id_verification.mode === 'required'
        || (s.id_verification.mode === 'required_by_category' && !!cat?.id_required);
    return { hostApproval: host, securityApproval: security, idRequired: id };
}

/** Is an OTP needed for this visitor? `isNew` = no existing profile with a verified mobile. */
export function otpRequired(s: PropertyVmsSettings, isNew: boolean): boolean {
    if (s.otp.when === 'every_visit') return true;
    if (s.otp.when === 'new_visitors') return isNew;
    return false;
}
