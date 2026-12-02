# Recruitment AiSensy approval and configuration pack

Create each template in English. Use the exact approved text and numbered variables below. The four new templates are interview rescheduled, interview cancelled, offer reminder, and pre-joining. Do not recreate templates already approved with matching text and variables.

After Meta approval, create a Live AiSensy API Campaign for each template. Use the campaign name below exactly, or map the actual campaign name under Recruitment → Outreach → Templates. Set AISENSY_API_KEY on the server. Never put it in browser code. Template variable count and order must match. No media header or interactive buttons are required by these text templates; links are body variables. Confirm the displayed previews match the approved text. Category suggestions are subject to Meta review.

## Job opening, with the application form

Template / API campaign: `hr_candidate_job_opening_v1`
Language: English (`en`). Suggested category: Marketing.

```text
Hello {{1}},

We at Autopilot Offices found your profile a good fit for the {{2}} role in {{3}}.

If you are interested, please apply here: {{4}}

Autopilot Offices Recruitment Team
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: location
- `{{4}}`: application_link

## Screening questions

Template / API campaign: `hr_candidate_screening_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

This is {{2}} from the {{3}} HR team. We have considered your profile for the {{4}} role in {{5}}.

If you are interested, please answer a few quick questions here: {{6}}

We will also call you shortly.
```

- `{{1}}`: first_name
- `{{2}}`: recruiter_name
- `{{3}}`: company
- `{{4}}`: role
- `{{5}}`: location
- `{{6}}`: screening_link

## Interview invite

Template / API campaign: `hr_candidate_interview_invite_v3`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Your interview for the {{2}} role at {{3}} is on {{4}}.

The job description, our company profile, the interview guidelines and how to join are here: {{5}}

Please confirm on the same page that you will attend.
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: company
- `{{4}}`: interview_time
- `{{5}}`: interview_page

## Interview reminder

Template / API campaign: `hr_candidate_interview_reminder_v2`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

This is a reminder of your interview on {{2}}.

{{3}}

Please review the interview details and confirm your attendance here: {{4}}
```

- `{{1}}`: first_name
- `{{2}}`: interview_time
- `{{3}}`: guidelines
- `{{4}}`: interview_page

## Assignment

Template / API campaign: `hr_candidate_assignment_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Thank you for your time so far on the {{2}} role at {{3}}. The next step is an assignment: {{4}}.

Please submit it by {{5}}. The brief, the files and where to submit are here: {{6}}
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: company
- `{{4}}`: assignment_title
- `{{5}}`: due_date
- `{{6}}`: assignment_link

## Documents to upload

Template / API campaign: `hr_candidate_documents_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Congratulations on being selected for the {{2}} role at {{3}}.

To prepare your offer, please upload your documents (such as your latest salary slips) here: {{4}}
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: company
- `{{4}}`: documents_link

## Letter of intent

Template / API campaign: `hr_candidate_loi_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Your letter of intent for the {{2}} role at {{3}}, with your salary breakup, is ready.

Please read it and accept or decline here: {{4}}
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: company
- `{{4}}`: loi_link

## Pre-joining contact (manual)

Template / API campaign: `hr_candidate_prejoining_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}}, checking in before you join as {{2}} on {{3}}. Please contact {{4}} at {{5}} if you need help.
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: joining_date
- `{{4}}`: recruiter_name
- `{{5}}`: recruiter_contact

## interview rescheduled

Template / API campaign: `hr_candidate_interview_rescheduled_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Your interview for the {{2}} role has been rescheduled to {{3}}.

Please check the updated details and confirm your attendance here: {{4}}
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: interview_time
- `{{4}}`: interview_page

## interview cancelled

Template / API campaign: `hr_candidate_interview_cancelled_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

Your interview for the {{2}} role has been cancelled.

Our recruiter will contact you.
```

- `{{1}}`: first_name
- `{{2}}`: role

## offer reminder

Template / API campaign: `hr_candidate_offer_reminder_v1`
Language: English (`en`). Suggested category: Utility.

```text
Hello {{1}},

This is a reminder to review your offer for the {{2}} role at {{3}}.

Please review your letter of intent and salary details, and submit your acceptance or decline using the link below:
{{4}}

Please contact our recruitment team if you need any clarification.

Regards,
{{3}} Recruitment Team
```

- `{{1}}`: first_name
- `{{2}}`: role
- `{{3}}`: company
- `{{4}}`: loi_link

## Existing recruitment templates

Keep existing `candidate_shortlisted_v1`, `candidate_not_shortlisted_v1`, `candidate_stage_update_v1`, and `candidate_assessment_invite_v2`. The older `candidate_interview_invite_v1` remains a fallback; use the new interview-page invitation above for the current flow. Their exact text is in [the existing HR template specification](whatsapp_templates_hr.md).

## Optional internal hiring-request campaigns

These use email when their server variables are unset. Existing text and variable order are in whatsapp_templates_hr.md section 1c.

| Campaign | Server variable |
|---|---|
| requisition_awaiting_v1 | AISENSY_REQUISITION_AWAITING_CAMPAIGN |
| requisition_reminder_v1 | AISENSY_REQUISITION_REMINDER_CAMPAIGN |
| requisition_escalated_v1 | AISENSY_REQUISITION_ESCALATED_CAMPAIGN |
| requisition_decided_v1 | AISENSY_REQUISITION_DECIDED_CAMPAIGN |
| requisition_update_v1 | AISENSY_REQUISITION_UPDATE_CAMPAIGN |

## Verification

Confirm approval, Live campaign status, exact campaign names and parameter count/order before a reviewed send to an authorized test number. This pack does not verify your AiSensy dashboard or send messages.

Provider reference: https://wiki.aisensy.com/en/articles/11501889-api-reference-docs
