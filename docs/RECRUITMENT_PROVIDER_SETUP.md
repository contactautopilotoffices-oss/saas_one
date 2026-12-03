# Recruitment provider activation

Apply `supabase/migrations/20261129000010_recruitment_provider_connections.sql` after the existing recruitment migrations, then deploy the code. Tokens are encrypted with the existing MAIL_TOKEN_KEY and never returned to browser clients. Do not rotate MAIL_TOKEN_KEY without migrating existing encrypted mail/provider tokens.

## Company email and HR Inbox

Recruitment → Email → mailbox settings now opens settings in the inbox. Reconnect the shared HR mailbox with sending permission if its original OAuth app credentials are unavailable. Existing grants require the exact client ID/secret that issued them; substituting another client cannot repair them.

Select hr@worksquare.in. Check emails initializes missing settings to Inbox, all dates (1970-01-01), manual mode. Alternatively choose Inbox and a starting date in mailbox settings and save. Use Sync now — preview, Continue preview as needed, and Import selected to store candidate resumes. No special resume folder is required. Previewing does not import files. Hourly automatic import remains opt-in after the first preview is complete.

Click Use for recruitment emails to select this mailbox for workflow messages, including interview invitations/reminders and offer emails. PDF/ICS attachments are uploaded to Zoho before sending; failed attachment upload stops the email. If no company mailbox is selected, the existing SMTP/Resend sender remains in use. Reconnect with Mail CREATE scope if necessary. No external send is retried after an uncertain result.

The inspected database had an HR connection without folder/date settings and an issuing OAuth client unavailable in the local server configuration. Live Inbox setup could not complete. Restore the original application's credentials or reconnect the HR mailbox; then use Check emails. This is separate from Calendar and Sign authorization.

## Google Calendar

Enable Google Calendar API on your Google Cloud project and configure an OAuth Web application. Set RECRUITMENT_GOOGLE_CLIENT_ID and RECRUITMENT_GOOGLE_CLIENT_SECRET on the server. Register this redirect exactly for each deployment:

Requested scopes: `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`.

`https://YOUR-APP-HOST/api/candidates/providers/callback`

Use Recruitment → Email → Calendar and signature integrations → Google Calendar → Connect. Authorize access, Refresh integrations, Choose calendar and select a writable calendar. Google consent/test-user or Workspace admin restrictions must allow the connecting HR account.

## Zoho Calendar and Zoho Sign

Set RECRUITMENT_ZOHO_CLIENT_ID and RECRUITMENT_ZOHO_CLIENT_SECRET for a Zoho server-based application. Existing Zoho app credentials can be reused when their callback is registered, but fresh consent for each service is still required. Set RECRUITMENT_ZOHO_DC to the account region (e.g. in or com). Register the same callback above in the issuing Zoho application.

Connect each service separately under Email → Calendar and signature integrations. Select a writable calendar after connecting Zoho Calendar. Zoho Sign must be enabled with suitable API access/credits for the connected account.

Requested Zoho Calendar scopes: `ZohoCalendar.calendar.READ,ZohoCalendar.event.ALL`. Requested Zoho Sign scope: `ZohoSign.documents.CREATE,ZohoSign.documents.READ`. Company Mail uses `ZohoMail.messages.READ,ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.CREATE`.

## Calendar workflow

Each candidate interview has Sync Google Calendar and Sync Zoho Calendar controls. Sync creates or updates a private event on the selected HR calendar, using the current interview time, role and location. Duration is one hour, matching existing calendar invitations. Resync after rescheduling or cancelling. Events are synchronized on demand; external free/busy is not yet used to propose slots and changes made in provider calendars are not imported. Existing interview invitation/RSVP messages continue to handle candidate/panel communication.

Keep the selected calendar unchanged once events have been synchronized. If switching calendars or recovering an unconfirmed request, Tech must reconcile the stored provider link with the provider first. An unconfirmed write is blocked from blind retries to prevent duplicates.

## Signature workflow

On an approved/released/accepted offer with its approved PDF uploaded, choose Prepare in Zoho Sign. The exact PDF and candidate recipient are used to create a draft. Open Review in Zoho Sign, place the signature field, review the recipient, and send from Zoho Sign. Check signature status in the app; once completed, Download signed offer retrieves the PDF from Zoho Sign.

Preparing a draft does not send a signature request or mark an offer accepted. Signing status is polled on request; there is no webhook/background polling. A changed offer PDF is blocked from reusing an old signature request. Reconcile/revoke the old request before preparing a revised document. Provider links/drafts do not replace the existing recruitment approval gates.

## AiSensy

Use [the approval pack](RECRUITMENT_AISENSY_APPROVAL_PACK.md) for exact template text, ordered variables and campaign settings. It includes all 11 current candidate-flow campaigns and identifies the four recent additions. Existing legacy and optional internal templates are linked there.

## Required live checks

Authorize all intended accounts; load Inbox and preview a real supported resume; review one candidate import; send an authorized email with PDF/ICS attachments; sync/reschedule/cancel a test interview; prepare and complete a test signature in Zoho Sign. These require live account authorization and are not replaced by mocked tests.
