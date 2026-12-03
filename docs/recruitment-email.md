# Recruitment email

The inbox uses the existing Recruitment workspace permissions and the existing connected Zoho mailbox. It never sends a reply, submits a hiring request or publishes an extracted candidate without HR review.

- AI assigns a priority, category, summary, reason and supporting quotation. Deadlines are suggestions from the email, not scheduling changes. Priorities can be overridden.
- Conversations can be assigned to yourself, starred, marked read/unread, completed or snoozed. A unique active position recruiter is assigned automatically when possible; unclear ownership stays unassigned in the team mailbox.
- My work shows your assigned email alerts. Team activity includes owners and unassigned mail. Alerts open the exact email, and the AI dashboard brief includes current alert and review counts.
- AI reply drafts open the existing editor and preview. Sending still rechecks the original permissions, blacklist, recipient and reviewed draft revision.
- Email applications can produce candidate drafts from their body and attached PDF/Word resumes. HR opens the source, corrects the full candidate form, then adds the profile. All sources use the existing unified identity resolver; conflicting contacts remain in Duplicate review. Resume uploads from other sources keep their current behaviour.
- Search covers all synced subjects, addresses and available body text. Choose dates, work filters, and 30, 50 or 100 emails per page. A body not yet fetched from Zoho is searchable by its preview until it is read/analysed. Historical backfill continues in the background.
- Plain text rendering preserves paragraphs, lists and links, collapses quoted history, and loads no email HTML scripts or tracking images.

## Deploy

Apply the existing candidate identity migration 12 and dashboard model migration 13 if still pending, then:

1. `supabase/migrations/20261129000014_recruitment_inbox.sql`
2. `supabase/migrations/20261129000015_recruitment_inbox_models.sql`

Both can be rerun without deleting existing messages, profiles, resumes or model selections. The read-only `scripts/recruitment/check_migrations.sql` includes them.

Deploy the application and its updated `vercel.json`. The authenticated `/api/cron/recruitment-email` runs every five minutes using the existing `CRON_SECRET`. It checks current integration access, reads the newest batch first and continues older pages; paused or disconnected mailboxes are skipped. Manual sync remains available. The inbox refreshes while open and when focused.

Automatic email sync defaults to on and can be switched off per mailbox. It does not grant Zoho send permission. Existing Inbox/folder and starting-date settings are respected. Initial historical import and AI processing are bounded batches, so a large mailbox takes several runs to finish. The existing candidate indexing cron processes queued resumes.

The new jobs `candidate_mail_triage` and `candidate_mail_profile` appear in HR AI model configuration. They reuse existing model credentials and fallbacks. An AI/provider failure leaves a visible retry state; it does not send or publish anything. Work flags are local to Recruitment and do not change Zoho read/star flags.
