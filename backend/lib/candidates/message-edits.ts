import { z } from 'zod';
import type { OutreachTemplate, PlaceholderValues } from './outreach-settings';

export const messageEditsSchema = z.object({
    email: z.object({ subject: z.string().trim().min(1).max(250).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(5000) }).optional(),
    fields: z.partialRecord(z.enum(['role','location','company','recruiter_name','joining_venue','recruiter_contact']), z.string().trim().min(1).max(900).regex(/^[^\r\n]+$/)).optional(),
});
export type MessageEdits = z.infer<typeof messageEditsSchema>;
export type MessagePreview = {
    emailTemplate?: {subject: string; body: string} | null;
    whatsappTemplate?: Pick<OutreachTemplate,'body'|'params'> | null;
    values?: PlaceholderValues;
};
