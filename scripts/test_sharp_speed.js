const sharp = require('sharp');
const fs = require('fs');

async function test() {
    const raw = Buffer.alloc(1920 * 1080 * 3, 128); // synthetic 1080p frame
    console.time('sharp-png');
    const png = await sharp(raw, { raw: { width: 1920, height: 1080, channels: 3 } }).resize({ width: 640 }).png().toBuffer();
    console.timeEnd('sharp-png');
    console.log('PNG size:', (png.length / 1024).toFixed(1), 'KB');

    console.time('sharp-jpeg');
    const jpeg = await sharp(raw, { raw: { width: 1920, height: 1080, channels: 3 } }).resize({ width: 640 }).jpeg({ quality: 80 }).toBuffer();
    console.timeEnd('sharp-jpeg');
    console.log('JPEG size:', (jpeg.length / 1024).toFixed(1), 'KB');
}
test();
