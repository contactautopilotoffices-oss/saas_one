import { z } from 'zod';

const scopes = z.enum(['all', 'assigned']);
export const visibilityRuleSchema = z.discriminatedUnion('subject_type', [
    z.object({ subject_type: z.literal('role'), subject: z.string().trim().min(1).max(100).regex(/^[a-z0-9_ -]+$/i), scope: scopes.nullable() }),
    z.object({ subject_type: z.literal('employee'), subject: z.string().uuid(), scope: scopes.nullable() }),
]);
export type VisibilityRule = z.infer<typeof visibilityRuleSchema>;
export type ClaimScope = z.infer<typeof scopes>;
export type VisibilityPerson = { id: string; full_name: string; email?: string | null; roles: string[] };
