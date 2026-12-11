/** Check a complete MediaRecorder part, never an individual upload chunk. */
export function isEmptyRecordingPart(bytes: Buffer): boolean {
    // Even the smallest supported container needs more than five bytes for audio.
    if (bytes.length <= 5) return true;

    if (bytes.readUInt32BE(0) === 0x1a45dfa3) {
        // WebM stores every media block inside a Cluster.
        const cluster = bytes.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
        return cluster < 0 || (bytes.indexOf(0xa3, cluster + 4) < 0 && bytes.indexOf(0xa1, cluster + 4) < 0);
    }

    if (bytes.toString('ascii', 4, 8) === 'ftyp') {
        // A browser MP4 can contain the initialization boxes and no media data.
        let offset = 0;
        while (offset + 8 <= bytes.length) {
            const size = bytes.readUInt32BE(offset) || bytes.length - offset;
            if (size < 8 || size > bytes.length - offset) return false; // Leave unfamiliar framing to the decoder.
            if (bytes.toString('ascii', offset + 4, offset + 8) === 'mdat' && size > 8) return false;
            offset += size;
        }
        return offset === bytes.length;
    }

    if (bytes.length >= 27 && bytes.toString('ascii', 0, 4) === 'OggS') {
        const firstPacket = 27 + bytes[26];
        if (bytes.toString('ascii', firstPacket, firstPacket + 8) !== 'OpusHead') return false;
        // Ogg Opus starts with two header packets. A lace below 255 ends a packet.
        let packets = 0;
        let offset = 0;
        while (offset + 27 <= bytes.length && bytes.toString('ascii', offset, offset + 4) === 'OggS') {
            const lacesEnd = offset + 27 + bytes[offset + 26];
            if (lacesEnd > bytes.length) return false;
            let pageEnd = lacesEnd;
            for (let i = offset + 27; i < lacesEnd; i++) {
                if (packets >= 2 && bytes[i] > 0) return false;
                pageEnd += bytes[i];
                if (bytes[i] < 255) packets++;
            }
            offset = pageEnd;
        }
        return offset === bytes.length;
    }

    return false;
}
