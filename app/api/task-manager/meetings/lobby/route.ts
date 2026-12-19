import sharp from 'sharp';
import { requireControlCentre } from '../../_shared/adminGuard';
import { lobbyBucket, lobbyFile, lobbyImages } from '@/backend/lib/meetings/lobby';

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function GET() {
    const guard = await requireControlCentre();
    if (!guard.ok) return guard.response;
    try {
        return Response.json({ images: await lobbyImages() });
    } catch {
        return fail('Could not load the guest lobby gallery. Check that lobby storage is set up.', 503);
    }
}

export async function POST(request: Request) {
    const guard = await requireControlCentre();
    if (!guard.ok) return guard.response;
    const max = 4 * 1024 * 1024;
    if (Number(request.headers.get('content-length')) > max) return fail('Image exceeds 4 MB.', 413);
    let image: Buffer;
    try {
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength > max) return fail('Image exceeds 4 MB.', 413);
        const input = sharp(bytes, { limitInputPixels: 32_000_000 });
        if (!['jpeg', 'png', 'webp'].includes((await input.metadata()).format)) return fail('Choose a JPG, PNG or WebP image.');
        image = await input.rotate().resize({ width: 2400, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
    } catch {
        return fail('Could not read that image. Choose a JPG, PNG or WebP photo.');
    }
    const { error } = await lobbyBucket().upload(crypto.randomUUID() + '.webp', image, { contentType: 'image/webp' });
    return error ? fail('Could not save the photo.', 503) : Response.json({ success: true });
}

export async function DELETE(request: Request) {
    const guard = await requireControlCentre();
    if (!guard.ok) return guard.response;
    const name = new URL(request.url).searchParams.get('name');
    if (!name || !lobbyFile.test(name)) return fail('Invalid photo.');
    const { error } = await lobbyBucket().remove([name]);
    return error ? fail('Could not remove the photo.', 503) : Response.json({ success: true });
}
