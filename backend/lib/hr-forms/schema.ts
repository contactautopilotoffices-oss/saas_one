import { z } from 'zod';

export const kinds = ['short', 'paragraph', 'choice', 'checkbox', 'dropdown', 'scale', 'date'] as const;
export const labels = {
  short: 'Short answer', paragraph: 'Long answer', choice: 'Multiple choice', checkbox: 'Checkboxes',
  dropdown: 'Dropdown', scale: 'Linear scale', date: 'Date',
};
export const isChoice = (kind: string) => ['choice', 'checkbox', 'dropdown'].includes(kind);
export const MAX_QUESTIONS = 60;
export const MAX_PASTE_LENGTH = 16000;
export const FOLLOW_UP_MAX = 500;
// Highest character limit per text kind; HR may set a lower one on each question.
export const TEXT_MAX = { short: 500, paragraph: 4000 } as const;
const isText = (kind: string): kind is keyof typeof TEXT_MAX => kind in TEXT_MAX;
export const answerLimit = (q: Pick<Question, 'kind' | 'maxLength'>) => isText(q.kind) ? q.maxLength ?? TEXT_MAX[q.kind] : 0;
export const followUpLimit = (q: Pick<Question, 'followUpMax'>) => q.followUpMax ?? FOLLOW_UP_MAX;
// A follow-up answer is stored beside the question's own answer, under this key.
export const followUpKey = (id: string) => id + ':followup';
export const hasFollowUp = (q: Pick<Question, 'followUp' | 'followUpPrompt'>) => !!q.followUp && !!q.followUpPrompt?.trim();
export const questionContent = z.object({
  label: z.string().trim().min(1, 'Enter a question.').max(300),
  kind: z.enum(kinds), required: z.boolean(),
  options: z.array(z.string().trim().min(1, 'Enter each option.').max(160)).max(50),
  scaleMax: z.number().int().min(2).max(10),
  lowLabel: z.string().trim().max(80), highLabel: z.string().trim().max(80),
  // An optional text box shown after the question; older forms have neither field.
  followUp: z.boolean().optional(), followUpPrompt: z.string().trim().max(200).optional(),
  // Optional lower character limits; missing means the highest limit.
  maxLength: z.number().int().min(1).max(TEXT_MAX.paragraph).optional(),
  followUpMax: z.number().int().min(1).max(FOLLOW_UP_MAX).optional(),
  // Quiz mode: points and the accepted answers. Accepted answers are never sent to people filling the form.
  points: z.number().int().min(0).max(100).optional(),
  correct: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
}).strict().refine(q => !isChoice(q.kind) || (q.options.length >= 2 && new Set(q.options).size === q.options.length),
  'Choice questions need at least two different options and no duplicates.')
  .refine(q => !q.followUp || !!q.followUpPrompt, 'Enter what the follow-up text box should ask, or untick it.')
  .refine(q => q.maxLength == null || (isText(q.kind) && q.maxLength <= TEXT_MAX[q.kind]),
    'A short answer can allow up to 500 characters and a long answer up to 4,000.')
  .refine(q => !q.correct?.length || (isChoice(q.kind) || q.kind === 'scale' ? q.correct.every(c => optionsFor(q).includes(c))
    : q.kind === 'short') && (q.kind === 'checkbox' || q.kind === 'short' || q.correct.length === 1),
    'Pick the correct answer from this question’s options.');
const questionSchema = questionContent.safeExtend({ id: z.uuid() });
// Form settings. Older forms have none stored and read as these defaults.
export const settingsSchema = z.object({
  collectEmail: z.enum(['none', 'input']).default('none'),
  progressBar: z.boolean().default(false),
  shuffle: z.boolean().default(false),
  anotherLink: z.boolean().default(true),
  showSummary: z.boolean().default(false),
  noAutosave: z.boolean().default(false),
  requiredDefault: z.boolean().default(false),
  quiz: z.boolean().default(false),
}).strict();
export type Settings = z.infer<typeof settingsSchema>;
export const settingsOf = (form: { settings?: Partial<Settings> | null }): Settings => settingsSchema.parse(form.settings ?? {});
export const definition = z.object({
  title: z.string().trim().min(1, 'Enter a form title.').max(180), description: z.string().trim().max(3000),
  welcome_message: z.string().trim().max(3000).optional(), thank_you_message: z.string().trim().max(3000).optional(),
  questions: z.array(questionSchema).min(1, 'Add a question.').max(MAX_QUESTIONS)
    .refine(qs => new Set(qs.map(q => q.id)).size === qs.length, 'Duplicate question ID.'),
  settings: settingsSchema.optional(),
});
export type Question = z.infer<typeof questionSchema>;
export type Definition = z.infer<typeof definition>;
export type Answers = Record<string, string | string[]>;
export type PublicForm = Definition & { version: number };
export type Score = { score: number; total: number };
export type Submitted = { received: true; thank_you_message?: string; score?: Score; summary?: Breakdown[] };
export type FormRow = { id: string; title: string; status: 'draft' | 'open' | 'closed'; response_count: number; updated_at: string };
export type Breakdown = { question: Question; counts: Record<string, number>; answered: number };
export type FormResponse = { number: number; submitted_at: string; questions: Question[]; answers: Answers };
export type ReportSection = { id: string; title: string; body: string };
export type ChatTurn = { role: 'user' | 'assistant'; text: string; at: string };
export type Report = { id: string; title: string; prompt: string; sections: ReportSection[]; chat: ChatTurn[]; through: number; version: number; updated_at: string };
export type Evidence = { number: number; question: string; text: string };
export type Overview = { summary: string; themes: { title: string; sources: Evidence[] }[]; through: number; sampled: number; at: string };
export type ManagedForm = PublicForm & FormRow & { share_token: string; overview: Overview | null };
export type Detail = { form: ManagedForm; responses: FormResponse[]; breakdowns: Breakdown[] };
export const PAGE_SIZE = 10;

export function newQuestion(required = false): Question {
  return { id: crypto.randomUUID(), label: '', kind: 'short', required, options: [],
    scaleMax: 5, lowLabel: '', highLabel: '' };
}

export function addImportedQuestions(form: ManagedForm, imported: Definition): ManagedForm {
  const messages = { welcome_message: imported.welcome_message || form.welcome_message,
    thank_you_message: imported.thank_you_message || form.thank_you_message };
  if (!imported.questions.length) return { ...form, ...messages };
  const [first] = form.questions;
  const starter = form.status === 'draft' && !form.response_count && form.questions.length === 1 &&
    ['', 'Untitled question'].includes(first.label.trim()) && !first.required &&
    ((first.kind === 'short' && !first.options.length) ||
      (first.kind === 'choice' && first.options.length === 2 && first.options[0] === 'Option 1' && first.options[1] === 'Option 2'));
  const existing = starter ? [] : form.questions;
  if (existing.length + imported.questions.length > MAX_QUESTIONS) {
    throw Error(`This form has room for ${MAX_QUESTIONS - existing.length} more questions. Paste a smaller section or remove questions first.`);
  }
  return { ...form, ...messages, title: form.title.trim() && form.title !== 'Untitled form' ? form.title : imported.title || 'Untitled form',
    description: form.description.trim() ? form.description : imported.description,
    questions: [...existing, ...imported.questions] };
}
export function optionsFor(q: { kind: string; scaleMax: number; options: string[] }) {
  return q.kind === 'scale' ? Array.from({ length: q.scaleMax }, (_, i) => String(i + 1)) : q.options;
}
const answerKey = z.string().regex(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:followup)?|email)$/i);
export const EMAIL_KEY = 'email';
// What people filling the form may see: everything except the accepted quiz answers.
export const publicQuestions = (questions: Question[]) => questions.map(q => { const shown = { ...q }; delete shown.correct; return shown; });
export function scoreOf(questions: Question[], answers: Answers): Score | null {
  const graded = questions.filter(q => q.points && q.correct?.length);
  if (!graded.length) return null;
  let score = 0;
  for (const q of graded) {
    const value = answers[q.id];
    const correct = q.correct ?? [];
    const right = q.kind === 'checkbox'
      ? Array.isArray(value) && value.length === correct.length && value.every(v => correct.includes(v))
      : typeof value === 'string' && (q.kind === 'short'
        ? correct.some(c => c.trim().toLowerCase() === value.trim().toLowerCase()) : correct.includes(value));
    if (right) score += q.points ?? 0;
  }
  return { score, total: graded.reduce((sum, q) => sum + (q.points ?? 0), 0) };
}
export const answerBody = z.record(answerKey, z.union([z.string().max(4000), z.array(z.string().max(160)).max(50)]));
export function validateAnswers(questions: Question[], input: Answers, settings?: Partial<Settings> | null): Answers {
  const askEmail = settings?.collectEmail === 'input';
  if (Object.keys(input).some(id => !(askEmail && id === EMAIL_KEY) && !questions.some(q => q.id === id || (hasFollowUp(q) && followUpKey(q.id) === id)))) {
    throw Error('An answer refers to an unknown question.');
  }
  const answers: Answers = {};
  if (askEmail) {
    const email = input[EMAIL_KEY];
    if (typeof email !== 'string' || !z.email().safeParse(email.trim()).success || email.length > 254) throw Error('Enter a valid email address.');
    answers[EMAIL_KEY] = email.trim();
  }
  for (const q of questions) {
    const note = input[followUpKey(q.id)];
    if (note != null && (typeof note !== 'string' || note.length > followUpLimit(q))) throw Error('Check your answer to “' + q.followUpPrompt + '”.');
    if (typeof note === 'string' && note.trim()) answers[followUpKey(q.id)] = note.trim();
    const value = input[q.id];
    if (value == null || (typeof value === 'string' ? !value.trim() : !value.length)) {
      if (q.required) throw Error('Please answer “' + q.label + '”.');
      continue;
    }
    let valid: boolean;
    if (q.kind === 'checkbox') {
      valid = Array.isArray(value) && new Set(value).size === value.length && value.every(v => q.options.includes(v));
    } else {
      valid = typeof value === 'string' && (
        isChoice(q.kind) || q.kind === 'scale' ? optionsFor(q).includes(value)
        : q.kind === 'date' ? z.iso.date().safeParse(value).success
        : value.length <= answerLimit(q));
    }
    if (!valid) throw Error('Check your answer to “' + q.label + '”.');
    answers[q.id] = typeof value === 'string' ? value.trim() : value;
  }
  return answers;
}
