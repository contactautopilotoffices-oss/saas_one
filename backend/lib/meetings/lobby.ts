import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export const lobbyBucket = () => supabaseAdmin.storage.from('guest-lobby');
export const lobbyFile = /^[a-f0-9-]{36}\.webp$/;

export async function lobbyImages() {
    const bucket = lobbyBucket();
    const { data, error } = await bucket.list('', { limit: 1000, sortBy: { column: 'created_at', order: 'asc' } });
    if (error) throw error;
    const names = data.map(file => file.name).filter(name => lobbyFile.test(name));
    if (!names.length) return [];
    const signed = await bucket.createSignedUrls(names, 3600);
    if (signed.error) throw signed.error;
    return signed.data.map(({ path, signedUrl }) => {
        if (!path || !signedUrl) throw new Error('Missing lobby image');
        return { name: path, url: signedUrl };
    });
}
