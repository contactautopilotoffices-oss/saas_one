/**
 * Unit tests for the pure VMS helpers (no database, no network).
 * Run: npm run test:vms   (uses tsx for TypeScript + path aliases)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { normalizeMobile, maskMobile, normalizeEmail } from '../../backend/lib/vms/phone';
import { DEFAULT_SETTINGS, readSettings, applyPolicy, requirementsFor, otpRequired, readPolicy, propertySettingsSchema } from '../../backend/lib/vms/settings';
import { readAadhaarQr, verificationRecord, nameMatch, AadhaarQrError } from '../../backend/lib/vms/aadhaar';

test('mobile numbers normalise the same way as the SQL helper', () => {
    assert.equal(normalizeMobile('98765 43210'), '+919876543210');
    assert.equal(normalizeMobile('+91-98765-43210'), '+919876543210');
    assert.equal(normalizeMobile('09876543210'), '+919876543210');
    assert.equal(normalizeMobile('919876543210'), '+919876543210');
    assert.equal(normalizeMobile('+44 7911 123456'), '+447911123456');
    assert.equal(normalizeMobile('12345'), null);
    assert.equal(normalizeMobile(null), null);
    assert.equal(maskMobile('+919876543210'), '+91 ••••••3210');
    assert.equal(normalizeEmail(' Ravi@Example.COM '), 'ravi@example.com');
    assert.equal(normalizeEmail('not-an-email'), null);
});

test('default settings reproduce today\'s behaviour', () => {
    const s = DEFAULT_SETTINGS;
    assert.equal(s.mode, 'SIMPLE');
    assert.equal(s.journeys.walk_in, true);
    assert.equal(s.journeys.kiosk_self_checkin, true);
    assert.equal(s.journeys.pre_registration, false);
    assert.equal(s.otp.when, 'never');
    assert.equal(s.photo, 'optional');
    assert.equal(s.id_verification.mode, 'off');
    assert.equal(s.approval.host, 'off');
    assert.equal(s.face.recognition, false);
    assert.equal(s.kiosk.require_pairing, false);
    assert.deepEqual(requirementsFor(s, 'visitor'), { hostApproval: false, securityApproval: false, idRequired: false });
    assert.equal(otpRequired(s, true), false);
});

test('bad stored settings fall back to defaults without losing good parts', () => {
    const s = readSettings({ otp: { when: 'every_visit' }, photo: 'sometimes', approval: 42 });
    assert.equal(s.otp.when, 'every_visit');
    assert.equal(s.photo, 'optional');
    assert.equal(s.approval.host, 'off');
    assert.deepEqual(readSettings(null), DEFAULT_SETTINGS);
});

test('the organisation floor switches off what it does not allow', () => {
    const wanted = propertySettingsSchema.parse({
        mode: 'SMART', face: { recognition: true, enrollment: true },
        id_verification: { mode: 'optional', methods: ['aadhaar_secure_qr'] },
        data: { retention_months: 60, cross_property_lookup: true },
    });
    const { settings, limited } = applyPolicy(wanted, readPolicy({ face_allowed: false, aadhaar_qr_allowed: false, max_retention_months: 12, cross_property_lookup_allowed: false }));
    assert.equal(settings.mode, 'SIMPLE');
    assert.equal(settings.face.recognition, false);
    assert.deepEqual(settings.id_verification.methods, ['other']);
    assert.equal(settings.data.retention_months, 12);
    assert.equal(settings.data.cross_property_lookup, false);
    assert.equal(limited.length, 4);
    // SIMPLE mode never runs face, whatever the toggles say.
    const simple = applyPolicy(propertySettingsSchema.parse({ face: { recognition: true, enrollment: true } }), readPolicy({}));
    assert.equal(simple.settings.face.recognition, false);
});

test('approval / ID rules by visitor type', () => {
    const s = propertySettingsSchema.parse({
        approval: { host: 'by_category', security: 'required' },
        id_verification: { mode: 'required_by_category' },
        categories: [
            { key: 'vendor', label: 'Vendor', host_approval: true, id_required: true },
            { key: 'guest', label: 'Guest' },
        ],
    });
    assert.deepEqual(requirementsFor(s, 'vendor'), { hostApproval: true, securityApproval: true, idRequired: true });
    assert.deepEqual(requirementsFor(s, 'guest'), { hostApproval: false, securityApproval: true, idRequired: false });
    // An invited visitor already approved by the host is not asked again.
    assert.equal(requirementsFor(s, 'vendor', { preApproved: true }).hostApproval, false);
    const otp = propertySettingsSchema.parse({ otp: { when: 'new_visitors' } });
    assert.equal(otpRequired(otp, true), true);
    assert.equal(otpRequired(otp, false), false);
});

// ---------------------------------------------------------------------------
// Aadhaar Secure QR — built here with a test key in the same format UIDAI uses.
// ---------------------------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { publicKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

function makeSecureQr(fields: string[], opts: { tamper?: boolean } = {}) {
    const text = Buffer.from(fields.join('\xff') + '\xff', 'latin1');
    const photo = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 251));
    const signed = Buffer.concat([text, photo]);
    const sig = sign('sha256', signed, privateKey);
    if (opts.tamper) signed[10] ^= 1;
    const zipped = gzipSync(Buffer.concat([signed, sig]));
    return BigInt(`0x${zipped.toString('hex')}`).toString(10);
}
const FIELDS = ['V2', '3', '123420190101120000000', 'Ravi Kumar', '01-01-1990', 'M', 'S/O X', 'Pune', '', '12', 'Area', '411001', 'PO', 'MH', 'Street', 'Sub', 'Vtc'];

test('Aadhaar Secure QR: valid signature is verified and only the last 4 digits are kept', () => {
    const r = readAadhaarQr(makeSecureQr(FIELDS), publicKey);
    assert.equal(r.kind, 'secure_qr');
    assert.equal(r.last4, '1234');
    assert.equal(r.maskedRef, 'XXXX-XXXX-1234');
    assert.equal(r.nameOnCard, 'Ravi Kumar');
    assert.equal(r.signatureValid, true);
    const rec = verificationRecord(r, 'ravi kumar');
    assert.equal(rec.method, 'aadhaar_secure_qr');
    assert.equal(rec.result, 'verified');
    assert.equal(rec.name_match, true);
    // Nothing else from the card is in the record.
    assert.ok(!JSON.stringify(rec).includes('Pune'));
    assert.ok(!JSON.stringify(rec).includes('1990'));
});

test('Aadhaar Secure QR: tampered data or wrong key fails; no key = sighted only', () => {
    assert.equal(readAadhaarQr(makeSecureQr(FIELDS, { tamper: true }), publicKey).signatureValid, false);
    assert.equal(readAadhaarQr(makeSecureQr(FIELDS), otherKey).signatureValid, false);
    assert.equal(verificationRecord(readAadhaarQr(makeSecureQr(FIELDS), otherKey), 'Ravi Kumar').result, 'failed');
    const noKey = readAadhaarQr(makeSecureQr(FIELDS), null);
    assert.equal(noKey.signatureValid, null);
    const rec = verificationRecord(noKey, 'Ravi Kumar');
    assert.equal(rec.method, 'aadhaar_sighted');
    assert.equal(rec.result, 'sighted');
});

test('Aadhaar: V1 layout, old XML QR, and junk input', () => {
    const v1 = readAadhaarQr(makeSecureQr(FIELDS.slice(1)), publicKey);
    assert.equal(v1.last4, '1234');
    assert.equal(v1.nameOnCard, 'Ravi Kumar');
    const xml = readAadhaarQr('<?xml version="1.0"?><PrintLetterBarcodeData uid="999988887777" name="Ravi Kumar" gender="M"/>', publicKey);
    assert.equal(xml.kind, 'old_xml_qr');
    assert.equal(xml.maskedRef, 'XXXX-XXXX-7777');
    assert.equal(verificationRecord(xml, 'Ravi Kumar').method, 'aadhaar_sighted');
    assert.throws(() => readAadhaarQr('hello', publicKey), AadhaarQrError);
    assert.throws(() => readAadhaarQr('1'.repeat(200), publicKey), AadhaarQrError);
});

test('name matching is forgiving of order, case and initials', () => {
    assert.equal(nameMatch('Ravi Kumar', 'RAVI KUMAR'), 'match');
    assert.equal(nameMatch('Kumar Ravi', 'Ravi Kumar'), 'match');
    assert.equal(nameMatch('R Kumar', 'Ravi Kumar'), 'match');
    assert.equal(nameMatch('Ravi', 'Ravi Kumar'), 'partial');
    assert.equal(nameMatch('Anita Shah', 'Ravi Kumar'), 'mismatch');
});
