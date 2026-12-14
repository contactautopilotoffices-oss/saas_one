import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ExitError } from './workflow';

const text = z.string().trim().min(1).max(3000);
const label = text.max(160);
const date = z.iso.date();
const at = z.iso.datetime({ offset: true });
const id = z.uuid();
const integer = z.number().int().safe();
const days = integer.min(1).max(3650);
const money = integer.min(0).max(1_000_000_000_000);
const list = z.array(id).max(150);
const grade = z.object({
  noticeDays: integer.min(0).max(730),
  belowAM: z.boolean(),
  basis: z.enum(['basic', 'gross']),
  divisor: integer.min(1).max(366),
});
const clearance = z.object({
  site: id,
  department: label.or(z.literal('')),
  label,
  owner: id.or(z.literal('manager')),
  mandatory: z.boolean(),
  offset: integer.min(-365).max(365),
});
export const exitRules = z.object({
  settlementDays: days,
  ackDays: days,
  itHours: integer.min(1).max(720),
  retainDays: days.max(36500),
  limitedDays: days,
  waiverDays: integer.min(0).max(730),
  abandonDays: days,
  attempts: integer.min(1).max(100),
  vendorEmail: z.email(),
  financeOwners: list,
  itOwners: list,
  adminOwners: list,
  grades: z.record(label, grade),
  clearances: z.array(clearance).max(300).refine(
    (lines) =>
      new Set(lines.map((l) => [l.site, l.department.toLowerCase(), l.label.toLowerCase()].join('/')))
        .size === lines.length,
    'Each clearance needs a unique label per template.',
  ),
  templates: z.object({ acknowledgement: text, relieving: text, experience: text }),
  reasonCodes: z.array(label).min(1).max(100),
}).partial().strict();
const op = <K extends string, T extends z.ZodRawShape>(name: K, fields: T) =>
  z.object({ action: z.literal(name), ...fields }).strict();
export const adminInput = z.discriminatedUnion('action', [
  op('policy', { revision: integer.nonnegative(), rules: exitRules }),
  op('terms', { employee: id, grade: label, days: integer.min(0).max(730), reference: label }),
  op('custody', { asset: id, employee: id, valuePaise: money }),
]);
export const exitCommand = z.discriminatedUnion('action', [
  op('start', {
    route: z.enum(['resignation', 'contract', 'probation', 'disciplinary', 'performance', 'abandonment']),
    employee: id.optional(),
    reference: label.optional(),
    date,
    reason: text,
  }),
  op('ack', {}),
  op('variation', {
    kind: z.enum(['waiver', 'shortfall', 'buyout']),
    date,
    amountPaise: integer.min(-1e12).max(1e12),
    reason: text,
  }),
  op('withdraw', { reason: text }),
  op('revise', { date, reason: text }),
  op('early', { at, reason: text }),
  op('reopen', { reason: text }),
  op('recommend', { reason: text }),
  op('decide', { approve: z.boolean(), reason: text }),
  op('confirm', { date }),
  op('schedule', { at }),
  op('it_confirm', { reason: text }),
  op('handover', { subject: label, openItems: text, documents: text, user: id }),
  op('sign', {}),
  op('interview', { code: label, themes: z.array(label).min(1).max(15), reason: text }),
  op('interview_unavailable', { code: label, reason: text }),
  op('clear', { item: id, reason: text, amountPaise: money }),
  op('hold', { item: id, reason: text, amountPaise: money }),
  op('escalated_hold', { item: id, reason: text }),
  op('asset', { item: id, state: z.enum(['returned', 'lost', 'damaged']) }),
  op('inputs', {
    through: date,
    attendanceDays: z.number().min(0).max(366).optional(),
    attendance: z.array(
      z.object({ employee_code: label, work_date: date, paid_days: z.number().min(0).max(1) }),
    ).min(1).max(366).optional(),
    leaveDays: z.number().min(0).max(1500),
    basicPaise: money,
    grossPaise: money,
    reference: text,
  }),
  op('generate', {}),
  op('release', { item: id }),
  op('pay', { item: id, date, reason: text }),
  op('letters', {}),
  op('acknowledge', { item: id }),
  op('contact', { at, channel: label, reason: text }),
  op('declare', { date, reason: text }),
  op('eligibility', { kind: z.enum(['eligible', 'ineligible', 'conditional']), reason: text }),
  op('replacement', { item: id }),
  op('close', {}),
]);
export const settlementColumns = [
  'Employee code',
  'Last working day',
  'Version',
  'Type',
  'Attendance days',
  'Leave days',
  'Encashment basis',
  'Divisor',
  'Leave encashment (paise)',
  'Recoveries (paise)',
  'Asset recoveries (paise)',
  'Notice type',
  'Contractual notice days',
  'Notice adjustment (paise)',
  'Net change (paise)',
  'Source reference',
  'Clearance evidence',
  'Asset evidence',
];
export type ReleasedPacket = {
  employee: string;
  code: string;
  lastDay: string;
  version: number;
  released: string;
  approvedBy: string;
  rows: unknown[][];
  clearances: {
    label: string;
    status: string;
    signedBy: string;
    signedAt: string | null;
    note: string | null;
  }[];
};
export function clearanceEvidence(data: ReleasedPacket) {
  return [
    data.employee + ' · ' + data.code,
    'Last working day ' + data.lastDay,
    'Settlement version ' + data.version,
    'Released ' + data.released + ' by ' + data.approvedBy,
    '',
    ...data.clearances.map((l) =>
      [l.label, l.status, l.signedBy, l.signedAt, l.note].filter(Boolean).join(' · ')
    ),
  ].join('\n');
}
export async function exitRpc(db: SupabaseClient, name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await db.rpc(name, args);
  if (!error) return data;
  const status: Record<string, number> = {
    P4000: 400,
    P4040: 404,
    P4090: 409,
    '42501': 403,
    '23505': 409,
    '23514': 400,
    '22007': 400,
    '22008': 400,
    '22P02': 400,
    P0002: 404,
  };
  throw new ExitError(
    status[error.code] || 503,
    error.code === '42501'
      ? 'You do not have permission for this exit action.'
      : error.code.startsWith('P4')
      ? error.message
      : error.code === '23505'
      ? 'This record already exists. Refresh the case.'
      : 'Unable to complete the exit request. Check the data and the MH6 migration.',
  );
}
