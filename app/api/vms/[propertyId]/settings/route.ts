/**
 * GET  /api/vms/[propertyId]/settings  effective Visitor Management settings (any member).
 * PUT  /api/vms/[propertyId]/settings  save them (property admin, org admin, master admin).
 *
 * Stored in property_features (feature_key 'visitor_management'); the org floor in
 * vms_face_settings.vms_policy limits what a property can switch on.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, loadRawSettings, loadPolicy, jsonError } from '@/backend/lib/vms/context';
import { FEATURE_KEY, propertySettingsSchema, applyPolicy } from '@/backend/lib/vms/settings';
import { readJson, handleError, type PropertyParams } from '@/backend/lib/vms/http';

export async function GET(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    try {
        const eff = await loadSettings(ctx.property);
        const raw = ctx.level === 'admin' ? (await loadRawSettings(propertyId)).settings : undefined;
        return NextResponse.json({
            settings: eff.settings,
            stored_settings: raw,
            org_policy: eff.policy,
            limited_by_org: eff.limited,
            saved: eff.stored,
            can_edit: ctx.level === 'admin',
            level: ctx.level,
            property: { id: ctx.property.id, name: ctx.property.name },
            channels: {
                whatsapp_otp: !!(process.env.VMS_OTP_WA_CAMPAIGN || process.env.VMS_FACE_OTP_CAMPAIGN),
                aadhaar_certificate: !!(process.env.VMS_UIDAI_CERT_PEM || process.env.VMS_UIDAI_CERT_PATH),
            },
        });
    } catch (e) {
        return handleError(e, 'settings GET');
    }
}

export async function PUT(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'admin');
    if (isResponse(ctx)) return ctx;
    const body = await readJson(request);
    const parsed = propertySettingsSchema.safeParse(body.settings ?? body);
    if (!parsed.success) {
        return jsonError('Some settings are not valid.', 400, { issues: parsed.error.issues.slice(0, 10).map(i => `${i.path.join('.')}: ${i.message}`) });
    }
    const keys = parsed.data.categories.map(c => c.key);
    if (new Set(keys).size !== keys.length) return jsonError('Each visitor category needs a different key.', 400);

    try {
        const { data: existing } = await supabaseAdmin
            .from('property_features')
            .select('property_id')
            .eq('property_id', propertyId)
            .eq('feature_key', FEATURE_KEY)
            .maybeSingle();
        const row = { settings: parsed.data, is_enabled: true };
        const { error } = existing
            ? await supabaseAdmin.from('property_features').update(row).eq('property_id', propertyId).eq('feature_key', FEATURE_KEY)
            : await supabaseAdmin.from('property_features').insert({ property_id: propertyId, feature_key: FEATURE_KEY, ...row });
        if (error) throw new Error(error.message);

        void supabaseAdmin.from('property_activities').insert({
            property_id: propertyId,
            user_id: ctx.caller.userId,
            action: 'vms_settings_updated',
            details: { mode: parsed.data.mode },
        });
        const policy = await loadPolicy(ctx.property.organization_id);
        const eff = applyPolicy(parsed.data, policy);
        return NextResponse.json({ ok: true, settings: eff.settings, limited_by_org: eff.limited });
    } catch (e) {
        return handleError(e, 'settings PUT');
    }
}
