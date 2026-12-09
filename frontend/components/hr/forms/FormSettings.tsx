'use client';
import type { ReactNode } from 'react';
import { settingsOf, type Definition, type Settings } from '@/backend/lib/hr-forms/schema';
import { Switch } from './QuestionEditor';
import { card, field, muted } from './styles';

function Row({ title, help, children, flag }: { title: string; help?: string; children: ReactNode; flag?: string }) {
  return <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 py-4 first:border-t-0 dark:border-slate-800">
    <div className="min-w-0 flex-1 basis-60">
      <p className="font-medium">{title}{flag && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">{flag}</span>}</p>
      {help && <p className={muted}>{help}</p>}
    </div>
    {children}
  </div>;
}

function Group({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return <section className={card + ' p-5 sm:px-7'} aria-label={title}>
    <h2 className="text-lg font-semibold">{title}</h2>
    <p className={muted + ' pb-2'}>{note}</p>
    {children}
  </section>;
}

export default function FormSettings({ form, onChange, collection }: { form: Definition; onChange: (next: Definition) => void; collection: ReactNode }) {
  const settings = settingsOf(form);
  const set = (values: Partial<Settings>) => onChange({ ...form, settings: { ...settings, ...values } });
  const toggle = (key: keyof Settings, title: string, help: string) =>
    <Row title={title} help={help}><Switch label={title} checked={!!settings[key]} onChange={v => set({ [key]: v })} /></Row>;
  const signIn = (title: string, help: string) =>
    <Row title={title} help={help} flag="Needs sign-in"><Switch label={title} checked={false} onChange={() => undefined} /></Row>;
  return <div className="mx-auto max-w-3xl space-y-4">
    {collection}
    <Group title="Quiz" note="Give points to answers and show each person their score">
      {toggle('quiz', 'Make this a quiz', 'Set points and correct answers on each question. People see their score after submitting.')}
    </Group>
    <Group title="Responses" note="How responses are collected">
      <Row title="Collect email addresses" help="“Responder types it” adds a required email box at the top of the form.">
        <select aria-label="Collect email addresses" className={field + ' w-auto min-w-48'} value={settings.collectEmail}
          onChange={e => set({ collectEmail: e.target.value as Settings['collectEmail'] })}>
          <option value="none">Do not collect</option>
          <option value="input">Responder types it</option>
          <option disabled>Verified (needs sign-in)</option>
        </select>
      </Row>
      {signIn('Send people a copy of their response', 'Emails a typed address, so it needs people to sign in first.')}
      {signIn('Allow response editing', 'People can change answers after submitting.')}
      {signIn('Limit to 1 response', 'One response per person.')}
    </Group>
    <Group title="Presentation" note="How the form looks to people filling it">
      <Row title="Welcome message" help="Shown at the top of the form.">
        <textarea aria-label="Welcome message" className={field} rows={2} maxLength={3000} placeholder="Optional introduction"
          value={form.welcome_message ?? ''} onChange={e => onChange({ ...form, welcome_message: e.target.value })} />
      </Row>
      {toggle('progressBar', 'Show progress bar', 'Shows how many questions are answered.')}
      {toggle('shuffle', 'Shuffle question order', 'Each person sees the questions in a different order.')}
      <Row title="Confirmation message" help="Shown after someone submits.">
        <textarea aria-label="Thank-you message" className={field} rows={2} maxLength={3000} placeholder="Your response has been recorded."
          value={form.thank_you_message ?? ''} onChange={e => onChange({ ...form, thank_you_message: e.target.value })} />
      </Row>
      {toggle('anotherLink', 'Show link to submit another response', 'After submitting, people can start a new response.')}
      {toggle('showSummary', 'Show results summary', 'After submitting, people see the counts for choice and scale questions.')}
      {toggle('noAutosave', 'Turn off saving answers in progress', 'By default, unfinished answers are kept on the person’s device until they submit.')}
    </Group>
    <Group title="Defaults" note="Applied to new questions in this form">
      {toggle('requiredDefault', 'Make questions required by default', 'New questions start as required.')}
    </Group>
  </div>;
}
