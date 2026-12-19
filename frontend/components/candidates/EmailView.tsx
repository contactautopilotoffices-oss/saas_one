'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Menu as MenuIcon, Paperclip, SlidersHorizontal, Upload, PanelRight, Clock3, CheckCheck, ChevronRight, CircleCheck, ArrowLeft,
  AlarmClock, Archive, ArchiveRestore, CalendarClock, ChevronDown, ChevronLeft, Download, FileText, Flag, Forward, Inbox, Loader2, Mail, MailOpen, PenSquare,
  Plus, RefreshCw, Reply, Search, Send, Settings, ShieldAlert, ShieldCheck, Sparkles, Star, Trash2, UserCheck, UserPlus, UserRound, X,
} from 'lucide-react';
import FormattedMail from './mailbox/FormattedMail';
import EmailBody from './EmailBody';
import EmailWorkPanel from './EmailWorkPanel';
import RecordForm from './RecordForm';
import type { EmailProfile, EmailWork } from '@/backend/lib/candidates/email-work';
import type { OutreachTemplate } from '@/backend/lib/candidates/outreach-settings';
import type { RecruitmentEmail } from '@/backend/lib/candidates/email';
import type { MailAttachment } from '@/backend/lib/candidates/mailbox';
import type { CandidateInput, CandidateRecord } from '@/backend/lib/candidates/types';
import { MailPanel } from './ResumeMail';
import ProviderConnections from './ProviderConnections';
import EmailCandidateContext, { InitialsAvatar } from './EmailCandidateContext';
import { api, qs } from './api';
import { BTN_PRIMARY, Dialog, EmptyState, Spinner, Toggle } from './ui';
import { formatDate, formatDateShort } from './format';
import MailComposer, { type ComposeStart } from './mailbox/MailComposer';
import CvReview from './mailbox/CvReview';
import { isResumeType, MAX_RESUME_BYTES } from '@/backend/lib/candidates/resume-pick';
import { IconButton, Menu, Tip } from './mailbox/parts';

/*
 * Owner 2026-12-17 (mailbox stage 1): the Email screen as HR's everyday mailbox, so they stop opening Zoho Mail.
 * Accounts on the left with folders and recruitment views, the email list, then the open email with its actions as
 * icons. It reads the same synced mail as before and writes through the same draft → send path. Stage 2: a mailbox
 * reconnected with the extra Zoho permission (can_manage) can archive, delete, mark spam and move in Zoho itself, and
 * shows Archive, Spam, Trash and mail sent from Zoho; Scheduled holds emails waiting to go out.
 */

interface Mailbox { id: string; address: string; connected: boolean; active: boolean; can_send: boolean; folder_name: string | null; folder_id: string | null; email_scan_start: number; email_auto_sync?: boolean; email_last_synced_at?: string | null; email_last_error?: string | null; can_manage?: boolean }
type Detail = { message: RecruitmentEmail; thread: RecruitmentEmail[]; requisitionId: string | null; work: EmailWork | null; profiles: EmailProfile[] };
type Folder = 'outbox' | 'inbox' | 'needs' | 'waiting' | 'important' | 'starred' | 'mine' | 'snoozed' | 'done' | 'sent' | 'scheduled' | 'drafts' | 'archive' | 'spam' | 'trash' | 'cvs';
const ENDPOINT = '/api/candidates/email';
const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-primary';

const FOLDERS: { id: Folder; label: string; icon: React.ComponentType<{ className?: string }>; query: Record<string, string> }[] = [
  { id: 'inbox', label: 'Inbox', icon: Inbox, query: { direction: 'incoming', state: 'active' } },
  { id: 'starred', label: 'Starred', icon: Star, query: { state: 'starred' } },
  { id: 'snoozed', label: 'Snoozed', icon: AlarmClock, query: { state: 'snoozed' } },
  { id: 'sent', label: 'Sent', icon: Send, query: { direction: 'outgoing', status: 'sent' } },
  { id: 'outbox', label: 'Sending issues', icon: ShieldAlert, query: { direction: 'outgoing', status: 'outbox' } },
  { id: 'scheduled', label: 'Scheduled', icon: CalendarClock, query: { direction: 'outgoing', status: 'scheduled' } },
  { id: 'drafts', label: 'Drafts', icon: FileText, query: { direction: 'outgoing', status: 'draft' } },
  { id: 'done', label: 'Done', icon: MailOpen, query: { state: 'done' } },
];
/** Zoho's own folders, shown once the mailbox is reconnected with the extra permission. */
const ZOHO_FOLDERS: { id: Folder; label: string; icon: React.ComponentType<{ className?: string }>; query: Record<string, string> }[] = [
  { id: 'archive', label: 'Archive', icon: Archive, query: { folder: 'archive' } },
  { id: 'spam', label: 'Spam', icon: ShieldAlert, query: { folder: 'spam' } },
  { id: 'trash', label: 'Trash', icon: Trash2, query: { folder: 'trash' } },
];
const VIEWS: { id: Folder; label: string; icon: React.ComponentType<{ className?: string }>; query: Record<string, string> }[] = [
  { id: 'needs', label: 'Needs reply', icon: Reply, query: { direction: 'incoming', state: 'open' } },
  { id: 'important', label: 'Important', icon: Flag, query: { state: 'important' } },
  { id: 'mine', label: 'Assigned to me', icon: UserCheck, query: { scope: 'mine' } },
];
const WAITING = { id: 'waiting', label: 'Waiting on them', icon: Clock3, query: { direction: 'incoming', state: 'waiting' } } as const;
const ALL_FOLDERS = [...FOLDERS, ...ZOHO_FOLDERS, ...VIEWS, WAITING];

/** "Asha Rao <asha@x.com>" → name and address; a bare address has no name. */
function party(raw: string) {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const address = (m ? m[2] : raw).trim();
  const name = m?.[1].trim() ?? '';
  return { name, address, label: name || address, initialsOf: name || address.split('@')[0].replace(/[._+-]+/g, ' ') };
}
const otherParty = (m: RecruitmentEmail) => party(m.direction === 'incoming' ? m.sender : m.recipient.split(',')[0] ?? m.recipient);
function dayDiff(iso: string): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.round((start(new Date()) - start(d)) / 86_400_000);
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function listTime(iso: string): string {
  const diff = dayDiff(iso);
  if (diff === null) return '—';
  if (diff === 0) return timeOf(iso);
  if (diff === 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return new Date(iso).toLocaleDateString('en-IN', { weekday: 'short' });
  return formatDateShort(iso);
}
const fullTime = (iso: string) => `${formatDate(iso)}, ${timeOf(iso)}`;
const size = (b: number) => b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
const ext = (name: string) => (name.split('.').pop() ?? '').toUpperCase().slice(0, 4);
const EXT_TONE: Record<string, string> = {
  PDF: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-200', DOC: 'bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-200',
  DOCX: 'bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-200', XLS: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200',
  XLSX: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200',
};
const PRIORITY_TONE: Record<string, string> = {
  urgent: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-200', important: 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200',
};
/** Snooze choices, worked out from now in the browser's own time. */
function snoozeChoices() {
  const at = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
  const today6 = at(0, 18), monday = at(((8 - new Date().getDay()) % 7) || 7, 9);
  return [
    ...(today6.getTime() > Date.now() + 30 * 60_000 ? [{ label: 'Later today', hint: '6:00 pm', at: today6 }] : []),
    { label: 'Tomorrow', hint: at(1, 9).toLocaleDateString('en-IN', { weekday: 'short' }) + ', 9:00 am', at: at(1, 9) },
    { label: 'Next week', hint: 'Mon, 9:00 am', at: monday },
  ];
}
const QUICK = ['Thanks, received.', 'Noted, I will get back to you shortly.', 'Can we talk tomorrow?'];

export default function EmailView({ orgId, onSettings }: { orgId: string; onSettings: () => void; onRequisitions: () => void }) {
  const [boxes, setBoxes] = useState<Mailbox[]>([]);
  const [boxId, setBoxId] = useState('');
  const [company, setCompany] = useState<string | undefined>();
  const [userId, setUserId] = useState('');
  const [folder, setFolder] = useState<Folder>('inbox');
  const [search, setSearch] = useState(''), [query, setQuery] = useState('');
  const [scan,setScan]=useState('');
  const [subject,setSubject]=useState(false),[attachments,setAttachments]=useState(false);
  const [senderInput,setSenderInput]=useState(''),[sender,setSender]=useState('');
  const [page, setPage] = useState(1);
  const [nonce, setNonce] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; messages: RecruitmentEmail[]; total: number; more?: boolean } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [files, setFiles] = useState<{ id: string; list: MailAttachment[] | null; error?: string } | null>(null);
  const [compose, setCompose] = useState<ComposeStart | null>(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [foldersToggled, setFoldersToggled] = useState(false);
  const [split, setSplit] = useState(false);
  const [filters, setFilters] = useState(false);
  const [from, setFrom] = useState(''), [to, setTo] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const reading = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [accountMenu, setAccountMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [showCandidate, setShowCandidate] = useState(false);
  const [review, setReview] = useState<EmailProfile | null>(null);
  const [cvCount, setCvCount] = useState(0);
  const foldersRef = useRef<HTMLElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = boxes.find(b => b.id === boxId);
  const sendBoxes = boxes.filter(b => b.connected && b.active && b.can_send);
  const def = ALL_FOLDERS.find(f => f.id === folder);
  const live=folder==='starred'&&!box?.can_manage?'':['inbox','sent','archive','trash','spam','starred'].includes(folder) ? folder : '';
  const cache=useRef(new Map<string,{time:number;data:{messages:RecruitmentEmail[];total:number;more?:boolean}}>());
  useEffect(()=>{cache.current.clear();},[nonce,orgId,boxId]);
  const key = JSON.stringify([orgId, boxId, folder, page, query, from, to, subject, sender, attachments]);
  const filtered = !!(query||from||to||sender||attachments);
  const canFindAll = folder==='inbox' && filtered && search.trim()===query && senderInput.trim()===sender;
  const messages = loaded?.key === key ? loaded.messages : [];
  const total = loaded?.key === key ? loaded.total : 0;

  const say = useCallback((text: string) => {
    clearTimeout(toastTimer.current); setToast(text);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    const ctrl = new AbortController();
    void api<{ connections: Mailbox[]; canRaise: boolean; userId: string; template?: OutreachTemplate; company?: string }>(`${ENDPOINT}${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
      if (ctrl.signal.aborted) return;
      if (!res.ok) { setError(res.error); return; }
      setCompany(res.data.company); setBoxes(res.data.connections); setUserId(res.data.userId);
      setBoxId(id => res.data.connections.some(c => c.id === id) ? id : res.data.connections.find(c => c.connected)?.id ?? res.data.connections[0]?.id ?? '');
    });
    return () => ctrl.abort();
  }, [orgId, nonce]);
  useEffect(() => {
    if (!boxId || !def) return;
    const hit=cache.current.get(key);
    if(hit && Date.now()-hit.time<30000){setLoaded({key,...hit.data});return;}
    setError('');
    const ctrl = new AbortController();
    void api<{ messages: RecruitmentEmail[]; total: number; more?: boolean }>(`${ENDPOINT}${qs({ orgId, view: 'messages', live, connectionId: boxId, page, pageSize: 50, q: query, from, to, subject, sender, attachments, ...def.query })}`, { signal: ctrl.signal }).then(res => {
      if (ctrl.signal.aborted) return;
      if (!res.ok) setError(res.error);
      else if (page > 1 && !res.data.messages.length && !res.data.more) setPage(Math.max(1, Math.ceil(res.data.total / 50)));
      else {
        if(cache.current.size>=8)cache.current.delete(cache.current.keys().next().value!);
        cache.current.set(key,{time:Date.now(),data:res.data});
        setLoaded({ key, ...res.data });
      }
    });
    return () => ctrl.abort();
  }, [orgId, boxId, def, live, page, query, key, from, to, subject, sender, attachments, nonce]);
  useEffect(() => { setSelection([]); list.current?.scrollTo(0, 0); }, [key]);
  useEffect(() => () => reading.current?.abort(), []);
  useEffect(() => { const t = setTimeout(() => { setQuery(search.trim()); setSender(senderInput.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [search,senderInput]);
  useEffect(() => {
    const refresh = () => {if(!document.hidden)setNonce(n => n + 1);}, timer = setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  useEffect(() => {
    if (!accountMenu) return;
    const away = (e: MouseEvent) => { if (!accountRef.current?.contains(e.target as Node)) setAccountMenu(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [accountMenu]);

  const call = async <T,>(action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true); setError('');
    const res = await api<T>(ENDPOINT, { json: { orgId, connectionId: boxId, action, ...extra } });
    setBusy(false);
    if (!res.ok) { setError(res.error); return null; }
    return res.data;
  };
  const load = useCallback(async (id: string, signal = reading.current?.signal) => {
    if (signal?.aborted) return;
    const res = await api<Detail>(`${ENDPOINT}${qs({ orgId, view: 'message', id })}`, { signal });
    if (signal?.aborted) return null;
    if (!res.ok) { setError(res.error); return null; }
    setDetail(res.data); return res.data;
  }, [orgId]);
  const openMessage = async (id: string) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setSelection([]); setFilters(false);
    setError(''); setAssistant(false); setShowCandidate(false);
    const d = await load(id, controller.signal);
    if (!d) return;
    if (d.message.connection_id !== boxId) setBoxId(d.message.connection_id);
    // Opening an email reads it, as in any mailbox.
    const listed=messages.find(m=>m.id===id);
    if (boxes.find(b=>b.id===d.message.connection_id)?.can_manage && d.message.message_id && (listed?.unread??d.work?.unread)){
      void api(ENDPOINT,{json:{orgId,action:'manage',id:d.message.id,change:'read'}}).then(r=>{if(r.ok)setNonce(n=>n+1);else setError(r.error);});
    }
    if (d.work?.unread) {
      const r = await api(ENDPOINT, { json: { orgId, action: 'work', id: d.work.id, version: d.work.version, unread: false } });
      if (r.ok && !controller.signal.aborted) {
        setDetail(current=>current?.message.id===d.message.id && current.work ? {...current,work:{...current.work,unread:false,version:current.work.version+1}} : current);
        setNonce(n => n + 1);
      }
    }
  };
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('mailId');
    if (id) void openMessage(id);
    // Only on arrival: a deep link opens its email once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const opened = detail?.message;
  const openedId = opened?.id;
  const openedIncoming = opened?.direction === 'incoming';
  useEffect(() => {
    if (!openedId || !opened?.message_id) return;
    const ctrl = new AbortController();
    setFiles({ id: openedId, list: null });
    void api<{ attachments: MailAttachment[] }>(`${ENDPOINT}${qs({ orgId, view: 'attachments', id: openedId })}`, { signal: ctrl.signal }).then(r => {
      if (!ctrl.signal.aborted) setFiles(r.ok ? { id: openedId, list: r.data.attachments } : { id: openedId, list: [], error: r.error });
    });
    return () => ctrl.abort();
  }, [orgId, openedId, opened?.message_id]);

  const patch = async (input: Record<string, unknown>, note: string, leave = false) => {
    const work = detail?.work;
    if (!work || !opened) return;
    const r = await call('work', { id: work.id, version: work.version, ...input });
    if (!r) return;
    say(note); setNonce(n => n + 1);
    if (leave) setDetail(null); else void load(opened.id);
  };
  const manage = async (action: string, note: string, leave = true) => {
    if (!opened) return;
    const r = await call('manage', { id: opened.id, change: action, archived:folder==='archive' });
    if (!r) return;
    say(note); setNonce(n => n + 1);
    if (leave) setDetail(null);
  };
  const sync = async () => {
    if (!box?.connected || !box.active) return;
    if(live){setNonce(n=>n+1);return;}
    setSyncing(true); setError('');
    const r = await api<{ added: number; complete: boolean }>(ENDPOINT, { json: { orgId, connectionId: boxId, action: 'sync' } });
    setSyncing(false);
    if (!r.ok) { setError(r.error); return; }
    say(r.data.added ? `${r.data.added} new email${r.data.added === 1 ? '' : 's'}` : 'No new email');
    setNonce(n => n + 1);
  };
  const connect = async (reconnect: boolean) => {
    setAccountMenu(false);
    const tab = window.open('', '_blank');
    if (!tab) { setError('Allow pop-ups for this site, then try again.'); return; }
    tab.opener = null;
    const result = await call<{ url?: string }>('connect-send', { reconnect });
    if (result?.url) { tab.location.href = result.url; say('Finish signing in to Zoho in the new tab, then come back here.'); }
    else { tab.close(); if (result) say('This mailbox is already connected.'); }
  };
  const reopenDraft = async (m: RecruitmentEmail) => {
    let replyTo: RecruitmentEmail | undefined;
    if (m.reply_to_id) {
      const r = await api<Detail>(`${ENDPOINT}${qs({ orgId, view: 'message', id: m.reply_to_id })}`);
      if (r.ok) replyTo = r.data.message;
    }
    const extras = await api<{ cc: string[]; bcc: string[]; html: string | null }>(`${ENDPOINT}${qs({ orgId, view: 'draft', id: m.id })}`);
    const people = (list: string[]) => list.map(email => ({ name: email, email, kind: 'contact' as const, detail: '' }));
    setCompose({ key: m.id, draftId: m.id, replyTo, subject: m.subject, body: m.body,
      to: replyTo ? undefined : people(m.recipient.split(',').map(a => a.trim()).filter(Boolean)),
      ...(extras.ok ? { cc: people(extras.data.cc), bcc: people(extras.data.bcc), html: extras.data.html ?? undefined } : {}) });
  };
  const replyTo = (m: RecruitmentEmail, body?: string) => setCompose({ key: crypto.randomUUID(), replyTo: m, body });
  const forward = (m: RecruitmentEmail) => setCompose({ key: crypto.randomUUID(), subject: `Fwd: ${m.subject.replace(/^fwd:\s*/i, '')}`.slice(0, 250),
    body: `\n\n---------- Forwarded message ----------\nFrom: ${m.sender}\nDate: ${fullTime(m.received_at)}\nSubject: ${m.subject}\n\n${m.body}`.slice(0, 20_000) });
  const closeReader = () => { reading.current?.abort(); setDetail(null); setAssistant(false); };
  const goFolder = (f: Folder) => {
    setScan('');setFolder(f); setPage(1); closeReader(); setAccountMenu(false);
    if (foldersRef.current && window.getComputedStyle(foldersRef.current).position === 'absolute') setFoldersToggled(false);
  };
  const selectable=messages.filter(m=>m.work||m.message_id);
  const picked=selectable.filter(m=>selection.includes(m.id));
  const selected=[...new Map(picked.flatMap(m=>m.work?[[m.work.id,m.work] as const]:[])).values()];
  const find=async(ids?:string[])=>{
    const r=await call<{id:string}>('find-cvs',ids?{ids}:{search:{q:query,from,to,subject,sender,attachments}});
    if (r) {setSelection([]);goFolder('cvs');setScan(r.id);}
  };
  const flag=async(items:RecruitmentEmail[],starred:boolean)=>{
    if(!box?.can_manage){await changeTasks(items.flatMap(m=>m.work?[m.work]:[]),{starred});return;}
    setBusy(true);setError('');
    const updated=new Set<string>();
    for(const m of items){
      const r=await api(ENDPOINT,{json:{orgId,action:'manage',id:m.id,change:starred?'flag':'unflag'}});
      if(!r.ok){setError(r.error);break;}
      if(m.work&&!updated.has(m.work.id)){
        updated.add(m.work.id);
        const saved=await api(ENDPOINT,{json:{orgId,action:'work',id:m.work.id,version:m.work.version,starred}});
        if(!saved.ok)setError(saved.error);
      }
    }
    if(opened&&detail?.work&&updated.has(detail.work.id))void load(opened.id);
    setBusy(false);setSelection([]);setNonce(n=>n+1);
  };
  const changeTasks = async (items: EmailWork[], fields: { starred: boolean } | { state: 'done' | 'open' }) => {
    setBusy(true); setError('');
    let failed = 0;
    for (const task of items) {
      const result = await api(ENDPOINT, { json: { orgId, action: 'work', id: task.id, version: task.version, ...fields } });
      if (!result.ok) failed++;
    }
    if (failed) setError(`${failed} conversation(s) could not be updated. Check the refreshed list and retry.`);
    setBusy(false); setSelection([]); setNonce(n => n + 1);
    if (work && items.some(t => t.id === work.id) && opened) {
      if ('state' in fields) closeReader(); else void load(opened.id, reading.current?.signal);
    }
  };

  const thread = detail ? [...detail.thread.filter(t => t.id !== detail.message.id), detail.message].sort((a, b) => a.received_at.localeCompare(b.received_at)) : [];
  const openedParty = opened ? otherParty(opened) : null;
  const work = detail?.work ?? null;
  const reviewProfiles = (detail?.profiles ?? []).filter(p => p.state === 'review');
  const fileList = files && files.id === openedId ? files.list : null;
  const cvFiles = (fileList ?? []).filter(f => isResumeType(f.name) && f.size<=MAX_RESUME_BYTES);
  const canSend = sendBoxes.length > 0;
  const index = messages.findIndex(m => m.id === openedId || (!!m.message_id && m.message_id===opened?.message_id));
  const allSelected = picked.length > 0 && picked.length === selectable.length;
  const openedStarred=(box?.can_manage?messages[index]?.flagged:undefined)??work?.starred??false;
  const allStarred = picked.every(m=>(box?.can_manage?m.flagged:undefined)??m.work?.starred);
  const refresh = <IconButton label={syncing ? 'Checking for new email…' : 'Check for new email'} tipBelow disabled={syncing || !box?.connected || !box.active} onClick={() => void sync()}>
    {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
  </IconButton>;
  const composeNew = () => {
    if (foldersRef.current && window.getComputedStyle(foldersRef.current).position === 'absolute') setFoldersToggled(false);
    setCompose({ key: crypto.randomUUID() });
  };
  const searchMail = (text: string) => { closeReader(); setSearch(text); if (folder === 'cvs') goFolder('inbox'); };

  const navItem = (f: { id: Folder; label: string; icon: React.ComponentType<{ className?: string }> }, badge?: number) => {
    const on = folder === f.id, Icon = f.icon;
    return <li key={f.id}><button type="button" aria-current={on ? 'page' : undefined} onClick={() => goFolder(f.id)}
      className={`flex h-10 w-full items-center gap-3 rounded-xl px-3 text-left text-sm transition-colors ${on ? 'font-bold' : 'font-medium text-text-primary hover:bg-surface-elevated'} ${FOCUS}`}>
      <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden /><span className="min-w-0 flex-1 truncate">{f.label}</span>
      {badge ? <span className={`rounded-full px-2 text-xs font-bold tabular-nums ${f.id === 'cvs' ? 'bg-primary text-white' : 'text-text-secondary'}`}>{badge}</span> : null}
    </button></li>;
  };

  return <section className="min-w-0 space-y-3" aria-label="Email">
    {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-800 dark:bg-red-500/10 dark:text-red-200">{error}
      <button type="button" className="ml-3 underline" onClick={() => setError('')}>Dismiss</button></p>}

    <div className="recruitment-inbox @container overflow-hidden rounded-2xl bg-surface shadow-[var(--w-shadow)]">
      <div className={`mail-layout ${foldersToggled ? 'folders-toggled' : ''} ${detail ? 'reading' : ''} ${split ? 'split' : ''}`}
        onKeyDown={e => { if (e.key === 'Escape') { setAccountMenu(false); setFilters(false); setFoldersToggled(false); } }}>
        <button type="button" aria-label="Close folders" className="mail-shade" onClick={() => setFoldersToggled(false)} />
        <nav aria-label="Mail folders" ref={foldersRef} className="mail-rail">
          <div ref={accountRef} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={accountMenu} onClick={() => setAccountMenu(o => !o)}
              className={`flex w-full items-center gap-2.5 rounded-xl p-2 text-left ring-1 ring-inset ring-border hover:bg-surface-elevated ${FOCUS}`}>
              <InitialsAvatar name={box?.address.split('@')[0] ?? 'Mail'} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-text-primary">{box?.address.split('@')[0] ?? 'No mailbox'}</span><span className="block truncate text-xs text-text-secondary">{box?.address ?? 'Connect one to start'}</span></span>
              <ChevronDown className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
            </button>
            {accountMenu && <div role="menu" aria-label="Email accounts" className="absolute left-0 top-full z-40 mt-1.5 w-full rounded-xl bg-surface p-1.5 shadow-[var(--w-shadow-drag)] ring-1 ring-border">
              <p className="px-2.5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-[0.06em] text-text-tertiary">Switch account</p>
              {boxes.map(b => <button key={b.id} type="button" role="menuitemradio" aria-checked={b.id === boxId} onClick={() => { setBoxId(b.id); goFolder(!b.can_manage && ZOHO_FOLDERS.some(f => f.id === folder) ? 'inbox' : folder); }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-elevated ${b.id === boxId ? 'bg-primary/5' : ''} ${FOCUS}`}>
                <InitialsAvatar name={b.address.split('@')[0]} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-text-primary">{b.address}</span>
                  <span className="block text-xs text-text-secondary">{!b.connected ? 'Disconnected' : !b.active ? 'Paused' : !b.can_send ? 'Read only' : 'Shared with Recruitment'}</span></span>
                {b.id === boxId && <span aria-hidden className="font-bold text-primary">✓</span>}
              </button>)}
              <div className="my-1 border-t border-border-subtle" />
              <button type="button" role="menuitem" onClick={() => void connect(true)} className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-semibold text-text-primary hover:bg-surface-elevated ${FOCUS}`}><Plus className="h-4 w-4" aria-hidden />Add another Zoho account</button>
              {box && box.can_send && <button type="button" role="menuitem" onClick={async () => { setAccountMenu(false); setBusy(true); const r = await api('/api/candidates/providers', { json: { orgId, action: 'company-mailbox', connectionId: boxId } }); setBusy(false); if (r.ok) say('Recruitment emails now go out from ' + box.address); else setError(r.error); }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-semibold text-text-primary hover:bg-surface-elevated ${FOCUS}`}><Send className="h-4 w-4" aria-hidden />Send recruitment emails from this one</button>}
              <button type="button" role="menuitem" onClick={() => { setAccountMenu(false); setSettingsOpen(true); }} className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-semibold text-text-primary hover:bg-surface-elevated ${FOCUS}`}><Settings className="h-4 w-4" aria-hidden />Mailbox settings</button>
            </div>}
          </div>
          <button type="button" disabled={!canSend} onClick={composeNew} title={canSend ? undefined : 'Connect a mailbox that can send first'}
            className={`mail-compose inline-flex h-12 items-center justify-center gap-2 rounded-xl text-[15px] font-extrabold text-white shadow-sm hover:bg-primary-dark disabled:opacity-50 ${FOCUS} focus-visible:ring-offset-2`}>
            <PenSquare className="h-[18px] w-[18px]" aria-hidden />Compose
          </button>
          <ul className="space-y-0.5">{FOLDERS.map(f => navItem(f))}{box?.can_manage && ZOHO_FOLDERS.map(f => navItem(f))}</ul>
          {box?.connected && !box.can_manage && <button type="button" onClick={() => void connect(true)} className={`rounded-xl bg-amber-50 px-3 py-2 text-left text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-200 ${FOCUS}`}>
            Reconnect to archive, delete and see Zoho folders →</button>}
          <div>
            <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-[0.06em] text-text-tertiary">For recruitment</p>
            <ul className="space-y-0.5">{VIEWS.map(f => navItem(f))}{navItem({ id: 'cvs', label: 'CV Review', icon: UserPlus }, cvCount)}</ul>
          </div>
          {box && <div className="mail-sync" title={box.email_last_error || undefined}>
            <CircleCheck size={16} className={box.connected && box.active && !box.email_last_error ? 'text-emerald-600' : 'text-amber-600'} />
            <div>Zoho Mail · {!box.connected ? 'Disconnected' : !box.active ? 'Paused' : box.email_last_error ? 'Check settings' : 'Connected'}
              <span>{box.email_last_synced_at ? `Checked ${listTime(box.email_last_synced_at)}` : 'Not checked yet'}</span></div>
          </div>}
        </nav>
        <div className="mail-main">
          <div className="mail-head">
            <IconButton label="Toggle mail folders" tipBelow onClick={() => setFoldersToggled(v => !v)}><MenuIcon /></IconButton>
            <div className="mail-search">
              <Search size={18} aria-hidden />
              <input type="search" aria-label="Search email" placeholder={subject&&live?'Search subject':'Search mail'} value={search} maxLength={200} onChange={e => searchMail(e.target.value)} />
              {search && <IconButton label="Clear search" tipBelow onClick={() => searchMail('')}><X /></IconButton>}
              <IconButton label="Search filters" tipBelow expanded={filters} pressed={filters || !!from || !!to || subject || attachments || !!sender} onClick={() => { setFilters(v => !v); closeReader(); if (folder === 'cvs') goFolder('inbox'); }}><SlidersHorizontal /></IconButton>
            </div>
            <div className="mail-head-actions">
              <button type="button" className="mail-upload" onClick={onSettings} title="Open resume uploads"><Upload size={17} />Upload resumes</button>
              <IconButton label="Mailbox settings" tipBelow onClick={() => setSettingsOpen(true)}><Settings /></IconButton>
              <IconButton label="Compose" tipBelow className="mail-mini-compose" disabled={!canSend} onClick={composeNew}><PenSquare /></IconButton>
            </div>
          </div>
          {(filters || from || to || (live && (subject || senderInput || attachments))) && folder !== 'cvs' && <div className="mail-dates">
            {live && <>
              <label>Search in <select aria-label="Search in" className="rounded-lg border border-border bg-surface p-1.5" value={subject?'subject':'all'} onChange={e=>{setSubject(e.target.value==='subject');setPage(1);}}>
                <option value="all">Entire email</option><option value="subject">Subject</option>
              </select></label>
              <label>Sender <input type="search" value={senderInput} maxLength={200} placeholder="Email or domain" onChange={e=>setSenderInput(e.target.value)}/></label>
              <label className="flex items-center gap-1"><input type="checkbox" style={{width:16}} checked={attachments} onChange={e=>{setAttachments(e.target.checked);setPage(1);}}/>Has attachments</label>
            </>}
            <label>From <input type="date" value={from} max={to || undefined} onChange={e => {setPage(1);setFrom(e.target.value);closeReader();}} /></label>
            <label>To <input type="date" value={to} min={from || undefined} onChange={e => {setPage(1);setTo(e.target.value);closeReader();}} /></label>
            <button type="button" onClick={() => { setPage(1);setFrom('');setTo('');setSender('');setSenderInput('');setSubject(false);setAttachments(false);setFilters(false); }}>Clear filters</button>
          </div>}
          {folder === 'cvs' ? <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <CvReview key={orgId+boxId+scan} connectionId={boxId} initialScan={scan} onBack={()=>goFolder('inbox')} orgId={orgId} onCount={setCvCount} onOpenEmail={id => { goFolder('inbox'); void openMessage(id); }} />
          </div> : <div className="mail-panes">
          <div className="mail-list">
            <div className="mail-tools flex-wrap" role="toolbar" aria-label="Mailbox actions">
              {selectable.length > 0 && <input type="checkbox" aria-label="Select all conversations on this page" checked={allSelected}
                ref={el => { if (el) el.indeterminate = !!picked.length && !allSelected; }}
                onChange={() => setSelection(allSelected ? [] : selectable.map(m=>m.id))} />}
              {picked.length ? <>
                <b>{picked.length} selected</b>
                {picked.some(m=>m.direction==='incoming')&&<button type="button" className="font-bold text-primary" disabled={busy} onClick={()=>void find(picked.filter(m=>m.direction==='incoming').map(m=>m.id))}>Find CVs</button>}
                <IconButton label={allStarred ? 'Unstar selected' : 'Star selected'} tipBelow disabled={busy} onClick={() => void flag(picked,!allStarred)}><Star /></IconButton>
                <IconButton label={folder === 'done' ? 'Return selected to inbox' : 'Mark selected done'} tipBelow disabled={busy||picked.some(m=>!m.work)} onClick={() => void changeTasks(selected,{state:folder === 'done' ? 'open' : 'done'})}><CheckCheck /></IconButton>
                <IconButton label="Clear selection" tipBelow onClick={() => setSelection([])}><X /></IconButton>
              </> : <>
                {refresh}
                <h2>{def?.label}</h2>
                <div className="mail-pagination">
                  {total > 0 && <span>{(page - 1)*50+1}–{Math.min(page*50,total)}{!loaded?.more && ' of '+total.toLocaleString('en-IN')}</span>}
                  <IconButton label="Newer emails" tipBelow disabled={page === 1} onClick={() => {closeReader();setPage(p => p - 1);}}><ChevronLeft /></IconButton>
                  <IconButton label="Older emails" tipBelow disabled={!loaded?.more && page*50 >= total} onClick={() => {closeReader();setPage(p => p + 1);}}><ChevronRight /></IconButton>
                </div>
                <IconButton className="mail-split" label="Split reading pane" tipBelow pressed={split} onClick={() => setSplit(v => !v)}><PanelRight /></IconButton>
              </>}
            </div>
            {canFindAll && total>0 && !opened && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-primary/5 px-4 py-2 text-sm">
              <span className="text-text-secondary">Review documents from all matching incoming emails, across pages.</span>
              <button type="button" disabled={busy} className="font-bold text-primary" onClick={()=>void find()}>Find CVs in all results</button>
            </div>}
            {['inbox','needs','waiting'].includes(folder) && <div className="mail-tabs">
              {[FOLDERS[0], VIEWS[0], WAITING].map(({id,label,icon:Icon}) => <button key={id} type="button" aria-pressed={folder===id} onClick={() => goFolder(id)}><Icon className="h-4 w-4"/>{id==='inbox'?'All':label}</button>)}
            </div>}
            <div ref={list} className="mail-scroll">
              {!boxes.length && loaded === null && !error && <p className="flex items-center gap-2 px-3 py-6 text-sm text-text-secondary"><Spinner />Loading…</p>}
              {boxes.length === 0 && <div className="px-3 py-8 text-center"><p className="text-sm text-text-secondary">No mailbox is connected yet.</p>
                <button type="button" className={`${BTN_PRIMARY} mt-3`} onClick={() => void connect(false)}>Connect Zoho Mail</button></div>}
              {boxId && loaded?.key !== key && <p className="flex items-center gap-2 px-3 py-6 text-sm text-text-secondary"><Spinner />Loading email…</p>}
              {boxId && loaded?.key === key && !messages.length && <p className="px-3 py-10 text-center text-sm text-text-secondary">{query ? `Nothing matches “${query}”.` : folder === 'inbox' ? 'You are all caught up.' : 'Nothing here.'}</p>}
              <ul aria-label="Emails">{messages.map(m => {
                const who = otherParty(m), unread = Boolean(m.unread??m.work?.unread) && m.direction === 'incoming';
                const task = m.work, checked = selection.includes(m.id), starred=(box?.can_manage?m.flagged:undefined)??task?.starred??false;
                const priority = task?.priority ?? '';
                const status = { draft:'Draft', scheduled:'Scheduled', failed:'Check if sent', unknown:'Check if sent', sending:'Sending', received:'', sent:'' }[m.status];
                const title = m.subject || '(No subject)';
                return <li key={m.id} className={`mail-row ${unread ? 'unread' : ''} ${checked || openedId===m.id ? 'highlight' : ''}`}>
                  {(task||m.message_id) && <div className="mail-mark">
                    <input type="checkbox" aria-label={'Select '+title} checked={checked} onChange={() => setSelection(ids => checked ? ids.filter(id => id!==m.id) : [...ids,m.id])} />
                    <button type="button" disabled={busy||(!task&&!box?.can_manage)} aria-pressed={starred} aria-label={(starred?'Unstar ':'Star ')+title} onClick={() => void flag([m],!starred)}>
                      <Star size={17} className={starred ? 'fill-amber-400 text-amber-500' : ''} />
                    </button>
                  </div>}
                  <button type="button" className="mail-open" aria-current={openedId===m.id || undefined} onClick={() => void openMessage(m.id)}>
                    <span className="mail-from">{unread && <span className="sr-only">Unread. </span>}{m.direction==='outgoing'?'To: ':''}{who.label}</span>
                    <span className="mail-summary"><span className="mail-subject">{title}</span><span className="mail-snippet">{m.body.replace(/\s+/g,' ').trim()}</span></span>
                    <span className="mail-tags">
                      {m.candidate_id && <span className="bg-violet-100 text-violet-900 dark:bg-violet-500/15 dark:text-violet-200">Candidate</span>}
                      {task?.state==='waiting' && folder==='inbox' && <span>Waiting</span>}
                      {PRIORITY_TONE[priority] && <span className={PRIORITY_TONE[priority]}>{priority}</span>}
                      {status && <span className={['failed','unknown'].includes(m.status)?PRIORITY_TONE.urgent:''}>{status}</span>}
                    </span>
                    <span className="mail-time" title={fullTime(m.received_at)}>{m.has_attachments && <Paperclip size={15} aria-label="Attachment" />}{listTime(m.received_at)}</span>
                  </button>
                </li>;
              })}</ul>
            </div>
          </div>

          <article aria-label="Open email" className="mail-reader">
            {!detail || !opened || !openedParty ? <div className="flex flex-1 items-center justify-center bg-surface-elevated/60 py-16"><EmptyState icon={Mail} title="No email open">Pick an email from the list to read it here.</EmptyState></div> : <>
              <div role="toolbar" aria-label="Email actions" className="flex flex-wrap items-center gap-0.5 border-b border-border px-3 py-1.5">
                <IconButton label="Back to the list" tipBelow onClick={closeReader}><ArrowLeft /></IconButton><span aria-hidden className="mx-1 h-5 w-px bg-border" />
                {!work && opened.message_id && <button type="button" className="font-bold text-primary" disabled={busy} onClick={async()=>{if(await call('create-task',{id:opened.id})){void load(opened.id);setNonce(n=>n+1);}}}>Create task</button>}
                {!work && box?.can_manage && opened.message_id && <IconButton label="Mark as unread" tipBelow disabled={busy} onClick={()=>void manage('unread','Marked as unread')}><Mail /></IconButton>}
                {work && (work.state === 'done' || work.state === 'snoozed'
                  ? <IconButton label="Move back to Inbox" tipBelow disabled={busy} onClick={() => void patch({ state: 'open' }, 'Moved back to Inbox', true)}><Inbox /></IconButton>
                  : <IconButton label="Mark done (moves it out of Inbox here)" tipBelow disabled={busy} onClick={() => void patch({ state: 'done' }, 'Marked done', true)}><MailOpen /></IconButton>)}
                {box?.can_manage && opened.message_id && (['archive', 'spam', 'trash'].includes(folder)
                  ? <IconButton label={folder === 'spam' ? 'Not spam · back to Inbox' : 'Move back to Inbox in Zoho'} tipBelow disabled={busy}
                      onClick={() => void manage(folder === 'spam' ? 'not-spam' : 'inbox', 'Moved back to Inbox')}>{folder === 'spam' ? <ShieldCheck /> : <ArchiveRestore />}</IconButton>
                  : <>
                      <IconButton label="Archive in Zoho" tipBelow disabled={busy} onClick={() => void manage('archive', 'Archived')}><Archive /></IconButton>
                      {openedIncoming && <IconButton label="Report spam" tipBelow disabled={busy} onClick={() => void manage('spam', 'Moved to Spam')}><ShieldAlert /></IconButton>}
                      <IconButton label="Delete (moves it to Trash in Zoho)" tipBelow disabled={busy} onClick={() => { if (window.confirm('Move this email to Trash in Zoho Mail?')) void manage('delete', 'Moved to Trash'); }}><Trash2 /></IconButton>
                    </>)}
                {work && <Menu label="Snooze" icon={<AlarmClock />} up={false} tipBelow disabled={busy} items={snoozeChoices().map(c => ({ label: c.label, hint: c.hint, onSelect: () => void patch({ state: 'snoozed', snoozedUntil: c.at.toISOString() }, `Snoozed until ${c.label.toLowerCase()}, ${c.hint}`, true) }))} />}
                {work && <IconButton label="Mark as unread" tipBelow disabled={busy} onClick={() => { if (box?.can_manage && opened.message_id) void api(ENDPOINT, { json: { orgId, action: 'manage', id: opened.id, change: 'unread' } }); void patch({ unread: true }, 'Marked as unread', true); }}><Mail /></IconButton>}
                {work && <span aria-hidden className="mx-1 h-5 w-px bg-border" />}
                {work && (work.owner_id === userId
                  ? <IconButton label="Assigned to you · click to unassign" pressed tipBelow disabled={busy} onClick={() => void patch({ ownerId: null }, 'Unassigned')}><UserCheck /></IconButton>
                  : <IconButton label={work.owner_name ? `Assigned to ${work.owner_name} · take it` : 'Assign to me'} tipBelow disabled={busy} onClick={() => void patch({ ownerId: userId }, 'Assigned to you')}><UserCheck /></IconButton>)}
                {work && <Menu label="Priority" icon={<Flag />} up={false} tipBelow disabled={busy} items={(['urgent', 'important', 'normal', 'low'] as const).map(p => ({ label: p[0].toUpperCase() + p.slice(1), checked: work.priority === p, onSelect: () => void patch({ priority: p }, `Priority set to ${p}`) }))} />}
                <button type="button" className="mail-assist" aria-label="Email assistant" title="Email assistant" aria-pressed={assistant} onClick={() => setAssistant(a => !a)}><Sparkles size={18}/><span>Email assistant</span></button>
                <span className="flex-1" />
                {index >= 0 && <div className="mail-pagination">
                  <span>{(page-1)*50+index+1}{!loaded?.more && ' of '+total.toLocaleString('en-IN')}</span>
                  <IconButton label="Previous email" tipBelow disabled={index===0} onClick={() => void openMessage(messages[index-1].id)}><ChevronLeft /></IconButton>
                  <IconButton label="Next email" tipBelow disabled={index===messages.length-1} onClick={() => void openMessage(messages[index+1].id)}><ChevronRight /></IconButton>
                </div>}
                <IconButton className="mail-split" label="Split reading pane" tipBelow pressed={split} onClick={() => setSplit(v => !v)}><PanelRight /></IconButton>
              </div>

              <div key={opened.id} className="mail-content min-h-0 flex-1 overflow-y-auto">
                {assistant && <div className="max-h-[50vh] overflow-y-auto"><EmailWorkPanel orgId={orgId} messageId={opened.id} work={work} profiles={detail.profiles ?? []} userId={userId} busy={busy}
                  onAction={async (action, input) => { const r = await call(action, input); if (r) setNonce(n => n + 1); return r; }} onRefresh={() => void load(opened.id)} onReply={body => replyTo(opened, body)} /></div>}

                <div className="px-6 pb-4 pt-5">
                  <div className="flex items-start gap-2">
                    <h2 className="min-w-0 flex-1 text-[22px] font-extrabold leading-snug text-text-primary">{opened.subject || '(No subject)'}</h2>
                    {(box?.can_manage||work) && opened.message_id && <IconButton label="Star" pressed={openedStarred} disabled={busy} onClick={()=>void flag([messages[index]??{...opened,work}],!openedStarred)}>
                      <Star className={openedStarred ? 'fill-amber-400 text-amber-500' : ''} /></IconButton>}
                  </div>
                  {work?.ai_summary && !assistant && <p className="mt-2 flex items-start gap-2 rounded-xl bg-violet-50 px-3 py-2 text-sm text-violet-950 dark:bg-violet-500/10 dark:text-violet-100">
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" aria-hidden /><span className="min-w-0 flex-1">{work.ai_summary}</span>
                    {PRIORITY_TONE[work.priority] && <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold capitalize ${PRIORITY_TONE[work.priority]}`}>{work.priority}</span>}</p>}

                  {/* Who this is, for recruitment. */}
                  {opened.candidate_id && <div className="mt-3 rounded-xl bg-violet-50 ring-1 ring-inset ring-violet-200 dark:bg-violet-500/10 dark:ring-violet-500/30">
                    <div className="flex flex-wrap items-center gap-3 px-3.5 py-2.5"><UserRound className="h-[18px] w-[18px] text-violet-700 dark:text-violet-300" aria-hidden />
                      <p className="min-w-0 flex-1 text-sm font-bold text-violet-950 dark:text-violet-100">{openedParty.label} is a candidate in the system</p>
                      <button type="button" aria-expanded={showCandidate} onClick={() => setShowCandidate(s => !s)} className={`rounded-lg px-2.5 py-1.5 text-sm font-bold text-violet-800 hover:bg-violet-100 dark:text-violet-200 dark:hover:bg-violet-500/20 ${FOCUS}`}>{showCandidate ? 'Hide details' : 'Show details'}</button></div>
                    {showCandidate && <div className="border-t border-violet-200 dark:border-violet-500/30"><EmailCandidateContext orgId={orgId} candidateId={opened.candidate_id} contact={openedParty} /></div>}
                  </div>}
                  {reviewProfiles.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-primary/5 px-3.5 py-2.5 ring-1 ring-inset ring-primary/25">
                    <UserPlus className="h-[18px] w-[18px] text-primary" aria-hidden />
                    <p className="min-w-0 flex-1 text-sm font-bold text-text-primary">CV ready to add: {reviewProfiles.map(p => p.fields.fullName || 'Unnamed').join(', ')}</p>
                    <button type="button" className={`h-9 rounded-lg bg-primary px-3.5 text-sm font-extrabold text-white hover:bg-primary-dark ${FOCUS}`} onClick={() => setReview(reviewProfiles[0])}>Review and add</button>
                    <IconButton label="Not a candidate" disabled={busy} onClick={async () => { const r = await call('dismiss-profile', { id: reviewProfiles[0].id }); if (r) { say('Will not be suggested again'); void load(opened.id); setNonce(n => n + 1); } }}><X /></IconButton>
                  </div>}
                  {openedIncoming && cvFiles.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-surface-elevated px-3.5 py-2.5 ring-1 ring-inset ring-border">
                    <FileText className="h-[18px] w-[18px] text-text-secondary" aria-hidden />
                    <p className="min-w-0 flex-1 text-sm font-semibold text-text-primary">Review attached documents before importing CVs.</p>
                    <button type="button" disabled={busy} className={`h-9 rounded-lg px-3.5 text-sm font-extrabold text-primary-dark ring-1 ring-inset ring-primary/40 hover:bg-primary/10 dark:text-primary ${FOCUS}`} onClick={() => void find([opened.id])}>Find CVs</button>
                  </div>}
                </div>

                <ol aria-label="Emails in this conversation" className="space-y-3 px-6 pb-4">
                  {thread.map(m => {
                    const who = party(m.sender), isOpen = m.id === opened.id;
                    return <li key={m.id} className={isOpen ? '' : 'rounded-xl ring-1 ring-inset ring-border-subtle'}>
                      {isOpen ? <div>
                        <div className="mail-sender flex items-start gap-3">
                          <InitialsAvatar name={who.initialsOf} />
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-baseline gap-x-2"><span className="font-bold text-text-primary">{who.label}</span>{who.name && <span className="mail-address text-sm text-text-secondary">&lt;{who.address}&gt;</span>}</p>
                            <p className="truncate text-sm text-text-secondary" title={`To ${m.recipient}`}>To {m.recipient} · {fullTime(m.received_at)}</p>
                          </div>
                          {m.direction === 'incoming' && <IconButton label={canSend ? `Reply to ${who.label}` : 'Replying needs a mailbox that can send'} disabled={!canSend} onClick={() => replyTo(m)}><Reply /></IconButton>}
                          <IconButton label="Forward" disabled={!canSend} onClick={() => forward(m)}><Forward /></IconButton>
                        </div>
                        {m.warning && <p role="status">{m.warning}</p>}
                        {m.html ? <FormattedMail key={m.id} html={m.html}/> : <div className="mail-body"><EmailBody text={m.body} /></div>}
                        {m.last_error && <p className="mt-2 pl-[3.25rem] text-sm text-red-700 dark:text-red-300">{m.last_error}</p>}
                      </div> : <button type="button" onClick={() => void openMessage(m.id)} className={`flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left ${FOCUS} rounded-xl`}>
                        <span className="max-w-[40%] shrink-0 truncate text-sm font-semibold text-text-primary">{who.label}</span>
                        <span className="min-w-0 flex-1 truncate text-sm text-text-secondary">{m.body.replace(/\s+/g, ' ').slice(0, 200)}</span>
                        <span className="shrink-0 text-xs text-text-tertiary">{listTime(m.received_at)}</span>
                      </button>}
                    </li>;
                  })}
                </ol>

                {opened.message_id && <div className="px-6 pb-4 pl-[4.75rem]">
                  {fileList === null && <p className="flex items-center gap-2 text-sm text-text-secondary"><Spinner />Checking for attachments…</p>}
                  {files && files.id === openedId && files.error && <p className="text-sm text-text-secondary">Attachments could not be listed: {files.error}</p>}
                  {fileList && fileList.length > 0 && <>
                    <p className="mb-2 text-xs font-bold uppercase tracking-[0.05em] text-text-secondary">{fileList.length === 1 ? '1 attachment' : `${fileList.length} attachments`}</p>
                    <ul className="flex flex-wrap gap-2">{fileList.map(f => {
                      const e = ext(f.name);
                      return <li key={f.id} className="flex max-w-full items-center gap-2.5 rounded-xl py-1.5 pl-2.5 pr-1 ring-1 ring-inset ring-border">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${EXT_TONE[e] ?? 'bg-surface-elevated text-text-secondary'}`}>{e || 'FILE'}</span>
                        <span className="min-w-0"><span className="block max-w-56 truncate text-sm font-semibold text-text-primary" title={f.name}>{f.name}</span><span className="block text-xs text-text-secondary">{size(f.size)}</span></span>
                        {e.toLowerCase()==='pdf' && <a target="_blank" rel="noopener noreferrer" className="text-sm text-primary" href={ENDPOINT+qs({orgId,view:'attachment',id:opened.id,attachmentId:f.id,preview:1})}>Preview</a>}
                        <a href={`${ENDPOINT}${qs({ orgId, view: 'attachment', id: opened.id, attachmentId: f.id })}`} download={f.name} aria-label={`Download ${f.name}`}
                          className={`group relative inline-flex h-9 w-9 items-center justify-center rounded-[10px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary ${FOCUS}`}>
                          <Download className="h-[18px] w-[18px]" aria-hidden /><Tip label="Download" />
                        </a>
                      </li>;
                    })}</ul>
                  </>}
                </div>}

                <div className="space-y-3 px-6 pb-6 pl-[4.75rem]">
                  {opened.status === 'draft' && opened.created_by === userId && <button type="button" className={BTN_PRIMARY} onClick={() => void reopenDraft(opened)}>Open draft</button>}
                  {opened.status === 'scheduled' && opened.created_by === userId && <div className="flex flex-wrap items-center gap-3 rounded-xl bg-sky-50 p-3 dark:bg-sky-500/10">
                    <CalendarClock className="h-5 w-5 text-sky-700 dark:text-sky-300" aria-hidden />
                    <p className="min-w-0 flex-1 text-sm font-semibold text-text-primary">Waiting to be sent at the time you chose.</p>
                    <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={async () => { const r = await call<{ message: RecruitmentEmail }>('unschedule', { id: opened.id }); if (r) { say('Back in Drafts'); setNonce(n => n + 1); setDetail(null); } }}>Cancel and edit</button>
                  </div>}
                  {['unknown', 'sending', 'failed'].includes(opened.status) && <div className="space-y-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-500/10">
                    <p className="text-sm text-text-primary">Sending was not confirmed. Look in this mailbox’s Sent folder in Zoho, then tell us what you found.</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={async () => { const r = await call<{ message: RecruitmentEmail }>('resolve', { id: opened.id, resolution: 'sent' }); if (r) { void load(opened.id); setNonce(n => n + 1); } }}>It was sent</button>
                      <button type="button" className="h-10 rounded-xl px-3.5 text-sm font-bold ring-1 ring-inset ring-border" disabled={busy} onClick={async () => { const r = await call<{ message: RecruitmentEmail }>('resolve', { id: opened.id, resolution: 'not_sent' }); if (r) { void load(opened.id); setNonce(n => n + 1); } }}>It was not sent</button>
                    </div>
                  </div>}
                  {openedIncoming && canSend && <>
                    <div className="flex flex-wrap gap-2">{QUICK.map(t => <button key={t} type="button" onClick={() => replyTo(opened, t)}
                      className={`h-9 rounded-full bg-surface px-3.5 text-sm font-semibold text-primary-dark ring-1 ring-inset ring-primary/30 hover:bg-primary/5 dark:text-primary ${FOCUS}`}>{t}</button>)}</div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => replyTo(opened)} className={`inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-bold text-text-primary ring-1 ring-inset ring-border hover:bg-surface-elevated ${FOCUS}`}><Reply className="h-4 w-4" aria-hidden />Reply</button>
                      <button type="button" onClick={() => forward(opened)} className={`inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-bold text-text-primary ring-1 ring-inset ring-border hover:bg-surface-elevated ${FOCUS}`}><Forward className="h-4 w-4" aria-hidden />Forward</button>
                    </div>
                  </>}
                </div>
              </div>
            </>}
          </article>
        </div>}
        </div>
      </div>
    </div>

    {compose && <MailComposer key={compose.key} orgId={orgId} start={compose} boxes={sendBoxes} boxId={sendBoxes.some(b => b.id === boxId) ? boxId : sendBoxes[0]?.id ?? ''} company={company}
      onClose={() => setCompose(null)} onSaved={note => { say(note); setNonce(n => n + 1); }}
      onSent={m => { setCompose(null); setNonce(n => n + 1); say(m.status === 'sent' ? `Sent to ${m.recipient}` : 'Sending was not confirmed. Check Sending issues.'); if (opened) void load(opened.id); }} />}

    {toast && <div role="status" className="fixed bottom-6 left-6 z-[70] max-w-[min(32rem,calc(100vw-3rem))] rounded-xl bg-[#171b22] px-4 py-3 text-sm font-semibold text-white shadow-[0_12px_30px_-10px_rgba(16,24,40,.4)]">{toast}</div>}

    <Dialog open={settingsOpen} onClose={() => { setSettingsOpen(false); setNonce(n => n + 1); }} title="Mailbox settings" labelId="inbox-settings" size="lg">
      <div className="space-y-5">
        {box && <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface-elevated p-3">
          <span className="min-w-0 flex-1 text-sm"><strong>{box.address}</strong><br /><span className="text-text-secondary">Reading folder: {box.folder_name || 'not chosen yet'}{box.email_last_error ? ` · ${box.email_last_error}` : ''}</span></span>
          <Toggle checked={Boolean(box.email_auto_sync)} label="Check for new email every 5 minutes" onChange={v => void (async () => { const r = await call('auto-sync', { enabled: v }); if (r) setNonce(n => n + 1); })()} />
          {(!box.can_send || !box.connected) && <button type="button" className={BTN_PRIMARY} onClick={() => void connect(true)}>Connect for sending</button>}
        </div>}
        <MailPanel orgId={orgId} onImported={() => setNonce(n => n + 1)} />
        <ProviderConnections orgId={orgId} />
      </div>
    </Dialog>

    {review && opened && <RecordForm key={`${review.id}:${review.version}`} orgId={orgId} record={null} open onClose={() => setReview(null)} title="Review CV before adding"
      draftKey={`email-profile:${review.id}:${review.version}`} initialInput={review.fields}
      create={async (fields: CandidateInput) => api<{ record: CandidateRecord }>(ENDPOINT, { json: { orgId, action: 'publish-profile', id: review.id, version: review.version, fields } })}
      onSaved={() => { setReview(null); say('Candidate profile created'); void load(opened.id); setNonce(n => n + 1); }} />}

    {busy && <span className="sr-only" role="status">Working…</span>}
  </section>;
}
