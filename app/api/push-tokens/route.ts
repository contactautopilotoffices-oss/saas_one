import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { createClient } from '@/frontend/utils/supabase/server';

async function updateRegistration(request: Request) {
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
        return NextResponse.json({ success: false, error: 'Use the portal to manage push notifications.' }, { status: 403 });
    }
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ success: false, error: 'Sign in to manage push notifications.' }, { status: 401 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body.browser !== 'string' || !/^[a-z0-9-]{16,96}$/i.test(body.browser)) {
        return NextResponse.json({ success: false, error: 'Invalid browser registration.' }, { status: 400 });
    }
    if (body.user_id !== undefined && body.user_id !== user.id) {
        return NextResponse.json({ success: false, error: 'The signed-in account changed.' }, { status: 409 });
    }

    const disconnect = request.method === 'DELETE';
    const token = disconnect ? null : body.token;
    if (token !== null && (typeof token !== 'string' || !token.trim() || token.length > 4096)) {
        return NextResponse.json({ success: false, error: 'Invalid push token.' }, { status: 400 });
    }

    const updated_at = new Date().toISOString();
    const stale = supabaseAdmin.from('push_tokens').update({ is_active: false, updated_at }).eq('browser', body.browser).eq('is_active', true);
    // Unlink the previous account before registering the new one so a failed registration cannot leave its alerts active.
    if (disconnect) stale.eq('user_id', user.id);
    else stale.neq('user_id', user.id);
    const { error: cleanupError } = await stale;
    if (cleanupError) return NextResponse.json({ success: false, error: 'Could not unlink previous push registrations.' }, { status: 500 });

    if (token) {
        const { error } = await supabaseAdmin.from('push_tokens').upsert({
            user_id: user.id,
            token,
            browser: body.browser,
            device_info: typeof body.device_info === 'string' ? body.device_info.slice(0, 1024) : null,
            is_active: true,
            updated_at,
        }, { onConflict: 'token' });
        if (error) return NextResponse.json({ success: false, error: 'Could not register push notifications.' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
}

export const POST = updateRegistration;
export const DELETE = updateRegistration;
