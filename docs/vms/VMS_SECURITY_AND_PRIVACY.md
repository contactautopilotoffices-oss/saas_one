# VMS — Security & Privacy (draft, Phase 0)

> Status: **draft for review**. Nothing here is implemented yet. This is not legal advice, and the Aadhaar and DPDP points must be confirmed by counsel before go-live.

## 1. OTP: WhatsApp (AiSensy) first, email as fallback

### 1.1 WhatsApp authentication template (create in AiSensy)

Meta's **AUTHENTICATION** category uses a fixed body text. You cannot write your own wording; you only pick options. Create it like this:

| Field | Value |
|---|---|
| Template name | `vms_visitor_otp_v1` |
| Category | **Authentication** |
| Language | English (`en`). Add Hindi (`hi`) as a second template only if needed. |
| Code delivery | **Copy code** button. Button text: `Copy code`. |
| Security recommendation | ✅ ON. Adds: *"For your security, do not share this code."* |
| Expiry footer | ✅ ON, **5 minutes**. Matches `OTP_TTL_MS` in `backend/lib/vms-face/otp.ts`. |
| Sample value for `{{1}}` | `482913` |

The visitor will see:

> **482913** is your verification code. For your security, do not share this code.
> _This code expires in 5 minutes._
> [ Copy code ]

After Meta approves it:
1. AiSensy → Campaigns → **+Launch → API Campaign**.
2. Pick `vms_visitor_otp_v1` and name the campaign `vms_visitor_otp`.
3. Set it **Live**.
4. Put the campaign name in the env var (see §1.3). The code is sent as both `templateParams: [code]` and `copyCode: code`; `AiSensyService.sendTemplate` already supports this (L90-97).

### 1.2 Companion templates (UTILITY category, own wording allowed)

| Name | Purpose | Body (variables) | Button |
|---|---|---|---|
| `vms_visitor_invite_v1` | Pre-registration invite | `Hi {{1}}, {{2}} has invited you to {{3}} on {{4}} at {{5}}. Please complete your registration before arrival.` (visitor, host, property, date, time) | URL button `https://<app>/visitor/register/{{1}}` (token) |
| `vms_visitor_pass_v1` | Pass ready after approval | `Hi {{1}}, your visit to {{2}} on {{3}} is confirmed. Show this pass at reception.` | URL button to the pass page (QR) |
| `vms_visit_update_v1` | Rejected, cancelled or rescheduled | `Hi {{1}}, your visit to {{2}} on {{3}} has been {{4}}. {{5}}` | none |

Host-facing templates already exist: `visitor_approval_requested_v1`, `visitor_approved_v1`, `visitor_rejected_v1`.

### 1.3 Delivery and fallback rules (proposed)

1. Generate a 6-digit code with `crypto.randomInt`. Store only `sha256(challengeId:code)`. Expiry 5 minutes; 3 wrong attempts per challenge. This reuses `backend/lib/vms-face/otp.ts`.
2. **Bind the challenge to the mobile/email and to a purpose**: walk-in, invite registration, face consent or checkout. Verification must match all of them; today it does not check the mobile.
3. Send by WhatsApp through `AiSensyService.sendTemplate`.
   - If AiSensy rejects the send (`success:false`, non-retryable), fall back to email at once.
   - If the send is accepted, show a **"Didn't get it? Send to email"** button after 30 s. AiSensy accepting a message does not prove it was delivered.
4. Email goes through `EmailService` (Resend, then SMTP), subject `Your visitor verification code`. The code appears in the body only, never in the subject.
   - Email is only possible when it is known: from an invite, an existing profile, or typed by the visitor.
   - With no email known, the final fallback is **manual verification by an authorised guard**. It records the reason and is audited (Flow D).
5. Limits are kept in the database, not memory: 3 sends per mobile per 15 minutes, 10 per mobile per day, 30 per IP per hour, plus a per-property daily cap (cost protection).
6. `screen_test` mode is allowed only for properties marked as test. It must never be on in production.
7. Env var names (no values in the repo): `VMS_OTP_WA_CAMPAIGN` (replaces `VMS_FACE_OTP_CAMPAIGN`, with the old name read as a fallback), `VMS_INVITE_WA_CAMPAIGN`, `VMS_PASS_WA_CAMPAIGN`.

> **An OTP proves control of a phone number, nothing more.** It is never treated as identity proof or authorisation. Approval and property policy still decide entry.

---

## 2. Aadhaar verification: what it takes

The four realistic routes, from easiest to hardest:

| # | Route | How it works | What you need | Cost | Recommendation |
|---|---|---|---|---|---|
| A | **Aadhaar Secure QR (offline)** | Reception scans the Secure QR printed on the Aadhaar card, e-Aadhaar PDF or mAadhaar app. We check UIDAI's digital signature with UIDAI's public certificate. This yields name, year/date of birth, gender, partial address, photo and the **last 4 digits only**. | No UIDAI licence. Act as an Offline Verification Seeking Entity: notice, consent, purpose limitation, no storing of the Aadhaar number. A QR scanner (tablet camera) and the UIDAI certificate. | Free | ✅ **Phase 4 default.** No OTP, but it is the strongest compliant check for a VMS. |
| B | **DigiLocker (Aadhaar OTP done by DigiLocker)** | The visitor taps "Verify with DigiLocker", signs in with their Aadhaar number and the **UIDAI OTP sent to their Aadhaar-linked mobile**, and consents. We receive a signed Aadhaar e-KYC document from DigiLocker. | Either register as a DigiLocker **Requester** (MeitY/NeGD partner onboarding: company KYC, use-case approval, app review), **or** use a licensed aggregator that already is one (e.g. Setu, Digio, IDfy, Signzy, Cashfree, Surepass; compare their contracts and DPAs). Also a consent screen and redirect callback page. | Aggregator fees, typically a few ₹ per verification (get quotes) | ✅ **This is the "Aadhaar with OTP" route.** Recommended where a property must have online Aadhaar verification. |
| C | Direct UIDAI OTP e-KYC (become an AUA/KUA) | Call UIDAI's authentication/e-KYC API ourselves | Licence from UIDAI. Since the 2025 amendment rules, a private entity needs approval from the relevant ministry/UIDAI for a "good governance / public interest" purpose. Also HSM, audited infrastructure and annual audits. | High (licence, audits) | ❌ Not proportionate for visitor management. Unlikely to be approved for this purpose. |
| D | Aggregator "Aadhaar OTP API" (sub-AUA) | Send the Aadhaar number to a vendor, who triggers a UIDAI OTP | Contract with a vendor operating under a KUA. **Legally the weakest basis for a VMS use case.** | ₹ per call | ⚠ Avoid unless counsel clears it. |

### Rules that apply whichever route is used

- **Aadhaar is voluntary.** The visitor must always be able to use another ID instead: driving licence, PAN, passport, voter ID, or a company ID sighted by a guard.
- **Never store the full Aadhaar number, the QR or XML payload, or the Aadhaar photo** unless a documented need exists. Store only:
  - method (`aadhaar_qr` / `digilocker`)
  - result
  - masked number (`XXXX-XXXX-1234`)
  - verified name
  - provider reference ID
  - timestamp
  - who verified it
- A separate, explicit consent with notice text and a version number, written to `vms_visitor_consents`.
- **DPDP Act 2023 and DPDP Rules 2025** need: a clear notice, consent that can be withdrawn, purpose limitation, a retention limit (proposed: ID verification result kept 12 months; raw data not kept at all), breach-notification readiness, and a grievance contact on the visitor portal.
- Face data (biometric) follows the same principles. It is opt-in, there is always a non-biometric path, the template stays with BioFRQ, and it is deleted on withdrawal or after the retention period.

### What we need from you for Aadhaar

1. Which properties actually need Aadhaar, and is it required or optional there?
2. Is offline Secure QR (route A) enough, or do you need online OTP (route B)?
3. For route B: register directly with DigiLocker (slow, free) or use an aggregator (fast, paid)? If an aggregator, which one(s) should I compare?
4. Who in the company acts as the data-protection / grievance contact shown to visitors?
