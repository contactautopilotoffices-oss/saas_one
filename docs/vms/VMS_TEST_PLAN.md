# VMS — how to test (branch `feature/vms-enterprise`)

This guide covers what was built in this branch, how to switch it on safely, and a
step-by-step manual test. Nothing here changes how the current visitor log, kiosk or
approval messages work until a property turns new options on in **Settings**.

---

## 0. What is in this branch

| Area | What you get |
|---|---|
| Database (P1) | One visitor profile per organisation per mobile, visit states and an append-only event trail, kiosk devices, ID-check results (masked only), consent records. All old visits back-filled; nothing old changed. |
| Database (P2) | Invitations + guests, a private photo bucket, and one guard so new no-approval visits do not send a misleading “approve this visitor” message. |
| Security fixes | `force-checkout` and `vms-summary` now check the caller belongs to the property; the main visitor route sanitises search; kiosk check-in / checkout / photo are rate-limited and can be limited to paired tablets; photos of existing visitors can no longer be overwritten by guessing a visitor ID. |
| Visitor Management → tabs | **Visitor log** (unchanged), **Reception desk**, **Invitations**, **Settings** (admins). |
| Reception desk | Walk-in with mobile lookup, OTP (WhatsApp → email), optional ID check incl. Aadhaar Secure QR, photo, approvals, scan visitor pass, checkout by code, close with reason. |
| Invitations | Host invites → visitor registers on a public link (`/visitor/register/<token>`) → QR pass (`/visitor/pass/<token>`) → reception scans on the day. |
| Kiosk | Pair a tablet with a 6-digit code; optional “only paired tablets” switch. |

Not in this branch (planned next, see `VMS_FACE_RECOGNITION.md`): face recognition at the
reception desk. The existing `/api/vms-face/*` code is untouched and still unused by the UI.

---

## 1. Apply the database changes (you run these; nothing was run by me)

Use the Supabase SQL editor on the project that holds live data (the `.env` project).

1. **Back up first** (Supabase → Database → Backups), or at least note the visitor count:
   ```sql
   SELECT count(*) FROM public.visitor_logs;
   ```
2. Run `sql/vms_p1_foundation.sql` (one transaction). If it stops with
   *“visitor_logs rows have NULL approval_status”*, tell me — it refuses on purpose so no
   false “approved” WhatsApp messages go out.
3. Run the verify queries at the bottom of that file (they are commented out). Expect:
   same visit count as step 1, every visit with a `visit_state`, and backup tables
   `vms_backup_visitor_logs_20261209` / `vms_backup_visitor_id_counters_20261209`.
4. Run `sql/vms_p2_invitations.sql`, then its verify queries (`vms-private` bucket has `public = false`).

Rollback, if ever needed: `sql/vms_p2_invitations_rollback.sql`, then
`sql/vms_p1_foundation_rollback.sql`. Both keep every visit row and the backups.

---

## 2. Settings (no secrets in this file — set the names, values in Vercel/env)

| Name | Needed for | If not set |
|---|---|---|
| `VMS_OTP_WA_CAMPAIGN` | WhatsApp OTP (AiSensy campaign for template `vms_visitor_otp_v1`) | OTP goes by email only |
| `VMS_INVITE_WA_CAMPAIGN` | WhatsApp invitation link (`vms_visitor_invite_v1`) | Email only; the inviter also sees the link to share by hand |
| `VMS_PASS_WA_CAMPAIGN` | WhatsApp pass link (`vms_visitor_pass_v1`) | Email only; the pass also shows on screen after registering |
| `VMS_UPDATE_WA_CAMPAIGN` | Cancelled / rejected message (`vms_visit_update_v1`) | Email only |
| `VMS_HOST_ARRIVED_WA_CAMPAIGN` | “Your visitor has arrived” to the host | Email only |
| `VMS_UIDAI_CERT_PEM` or `VMS_UIDAI_CERT_PATH` | Aadhaar Secure QR signature check (UIDAI public certificate, downloaded from the UIDAI site) | Aadhaar scans are recorded as **sighted**, never **verified** |
| `VMS_OTP_SCREEN_TEST=true` | **Local testing only**: shows the code on screen when no channel works | Ignored when `NODE_ENV=production` |

Template wording is in `VMS_SECURITY_AND_PRIVACY.md` §1.

---

## 3. Automated checks (already run on this branch)

```powershell
npm run test:vms
```

Runs the P1 and P2 migrations on a real Postgres (PGlite) with copies of the live tables
and 7 legacy visits, plus unit tests for phone numbers, settings, approval rules and the
Aadhaar Secure QR reader (signed with a test key in UIDAI's format). The database tests
take a few minutes.

Typecheck of the VMS files and lint of the new files were also run (see the change notes).

---

## 4. Manual test, step by step

Use a test property first. Sign in as a **property admin**.

### A. Nothing changed by default
1. Open Visitor Management. The **Visitor log** tab looks and works exactly as before.
2. Open the public kiosk (`/kiosk/<propertyId>`), check someone in and out with the visitor ID. Works as before.
3. The host still gets the usual approval WhatsApp/email for kiosk check-ins.

### B. Settings
1. **Settings** tab → change “Mobile OTP” to *New visitors only*, “ID check” to *Optional*,
   tick *Aadhaar Secure QR*, turn on *Pre-registration*. Save → “Saved”.
2. Sign in as a security guard / staff: the **Settings** tab is not shown; **Reception desk** is.
3. Sign in as a tenant: only **Visitor log** and (if pre-registration is on) **Invitations**.

### C. Walk-in at the reception desk
1. **Reception desk → New walk-in**, enter a new mobile → *Next* → “New visitor”.
2. Fill name, host, type. *Send code* → code arrives on WhatsApp (or email; *Send to email instead* works).
   Wrong code 3 times → “Too many wrong attempts”. Correct code → “verified”.
3. *Check in* → shows the visitor ID and an 8-character **checkout code**.
4. The visitor appears under **Inside now**. Try *New walk-in* with the same mobile → “Already inside”.
5. Check out with the code (box at the top) → gone from **Inside now**. Using the code again → “already checked out”.
6. New walk-in with the same mobile again → “Returning visitor VIS-… · 1 visit(s)”, name prefilled, no OTP asked (*New visitors only*).

### D. Override with a reason
1. Set OTP to *Every visit*. New walk-in, skip the code, write a reason in “Or write why…” → checks in.
2. The visit’s event trail records `OVERRIDE` with the reason (`vms_visit_events`).

### E. Approvals
1. Settings → Host approval *Always*. New walk-in → “Waiting for approval”; the host gets the usual approval message.
2. On the desk the visitor is under **Waiting**. *Let in* before approval asks for a reason.
3. Host approves (their usual link, or *Approve* on the desk) → “approved”; the visitor is **still waiting** until reception clicks *Let in*.

### F. Aadhaar Secure QR (optional, voluntary)
1. In a walk-in, ID type *Aadhaar (scan QR)*, tick consent, *Scan Aadhaar QR*, scan the QR on the back of an Aadhaar card / e-Aadhaar PDF.
2. Without the UIDAI certificate → “Sighted · XXXX-XXXX-1234”. With it → “Verified …”, plus name match.
3. Check `vms_id_verifications`: only `XXXX-XXXX-1234`, name on card, result. No photo, address or date of birth anywhere.
4. Old printed Aadhaar (XML QR) → “Sighted”.

### G. Invitations → pass → arrival
1. **Invitations → Invite a visitor** (as a tenant or staff) for today, with a time. The visitor gets WhatsApp/email with a link; the inviter also sees the link.
2. Open the link on a phone (signed out). Confirm details, enter the code if OTP is on, tick consent, *Complete registration*.
   - With “Invited visitors: Host approves” → “waiting for your host”. Host approves in **Invitations** → pass sent.
   - With “Pass issued at once” → *Open my pass* shows the QR.
3. Registering does **not** check the visitor in: they are under **Expected today**, not **Inside now**.
4. Reception → *Scan visitor pass* → details shown → *Let in* → **Inside now**. Scanning again → “already been used”.
5. Scan a pass for another day / outside the time window → asks for a reason.
6. *Cancel* an invitation → the visitor gets a cancellation message; the pass stops working.

### H. Kiosk pairing
1. Settings → *Pair a tablet* → 6-digit code. On the tablet open `/kiosk/<propertyId>?pair=1`, enter the code → “Paired”.
2. Turn on “Only paired tablets may use the kiosk”, save. An unpaired browser on the kiosk page → check-in fails with “This kiosk is not paired”. The paired tablet keeps working.
3. *Unpair* → that tablet stops working at once.

### I. Security spot-checks
1. Signed in as a user of another property, call `GET /api/properties/<propertyId>/vms-summary` → 403.
2. `POST /api/vms/<propertyId>/force-checkout` as a user of another property → 403.
3. Upload a photo for an old visitor ID without signing in → 403.

---

## 5. Known limits

- Rate limits on public endpoints are per server instance (in memory) — a speed bump; the
  OTP limits are counted in the database and hold across instances.
- The board shows invitations only after the P2 SQL is applied (before that it shows visits only).
- Photos taken at the new desk still go to the existing `visitor-photos` bucket; moving to the
  private `vms-private` bucket (and copying old photos) is a follow-up.
- Face recognition at the desk is not wired yet.
