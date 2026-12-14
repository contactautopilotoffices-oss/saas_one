import { z } from 'zod';

export const events = {
  raised: 'Request submitted',
  review: 'Approval passed to the next person',
  decided: 'Request approved or rejected',
  changes: 'Sent back, held, resumed or withdrawn',
  opened: 'Approved position opened',
  followup: 'Reminders and escalations',
} as const;
export const recipients = {
  director: 'Directors',
  hr: 'HR team',
  manager: 'Reporting manager',
  hod: 'Department head',
  requester: 'Requester',
  approver: 'Assigned approver',
} as const;
export const channels = { app: 'In-app', whatsapp: 'WhatsApp', email: 'Email' } as const;
export type Stage = keyof typeof events;
export type Audience = keyof typeof recipients;
export type Channel = keyof typeof channels;
export const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T)[];
export type NoticeRules = Record<Stage, Record<Audience, Channel[]>>;

export function defaultRules(): NoticeRules {
  return Object.fromEntries(
    keys(events).map((stage) => [
      stage,
      Object.fromEntries(
        keys(recipients).map((role) => {
          const enabled =
            role === 'director' ||
            role === 'approver' ||
            role === 'hr' ||
            (role === 'requester' && ['decided', 'changes', 'followup'].includes(stage)) ||
            (role === 'hod' && stage === 'raised');
          return [role, enabled ? ['app', 'email'] : []];
        }),
      ),
    ]),
  ) as NoticeRules;
}

const routeSchema = z.record(z.enum(keys(recipients)), z.array(z.enum(keys(channels))).max(3));
export const ruleSchema = z
  .record(z.enum(keys(events)), routeSchema)
  .refine(
    (rules) => keys(events).every((stage) => rules[stage].director.length > 0),
    'Keep at least one director channel for every event.',
  );
export interface OrgPerson {
  id: string;
  user_id: string | null;
  name: string;
  department: string | null;
  designation: string | null;
  code: string;
  manager_id: string | null;
  manager_hint: string | null;
  director: boolean;
  login_active: boolean;
  hr_eligible: boolean;
}
export interface OrgSnapshot {
  revision: string;
  people: OrgPerson[];
  grants: string[];
  hrReviewerIds: string[];
  heads: { department: string; userId: string }[];
  rules: NoticeRules | null;
}
export interface OrgEdit {
  id: string;
  managerId?: string | null;
  canRaise?: boolean;
}

export function channelRecipients(
  rules: NoticeRules,
  stage: Stage,
  members: Record<Audience, (string | null | undefined)[]>,
) {
  const result: Record<Channel, Set<string>> = { app: new Set(), whatsapp: new Set(), email: new Set() };
  for (const role of keys(recipients))
    for (const channel of rules[stage][role]) {
      for (const id of members[role]) if (id) result[channel].add(id);
    }
  return result;
}
