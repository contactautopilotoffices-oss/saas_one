import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCaller, isCallerError } from '@/backend/lib/auth/callerAccess';
import { ensureCity } from '@/backend/lib/cities';

export async function GET(request: NextRequest) {
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;

    const { data, error } = await supabaseAdmin
        .from('cities')
        .select('id, name')
        .eq('is_active', true)
        .order('name', { ascending: true });

    if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ cities: data || [] });
}

export async function POST(request: NextRequest) {
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;

    const body = await request.json().catch(() => ({}));
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) {
        return NextResponse.json({ error: 'City name is required' }, { status: 400 });
    }

    const city = await ensureCity(name);
    if (!city) {
        return NextResponse.json({ error: 'Failed to create city (ensure cities migration is applied)' }, { status: 500 });
    }
    return NextResponse.json({ city }, { status: 201 });
}
