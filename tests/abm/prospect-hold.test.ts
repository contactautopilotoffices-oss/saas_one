import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSequenceRecipients, toonCells } from '../../backend/lib/crm/abmLinkedinSequence';
import {
    leadHold, holdNote, pausedDays, shiftDate, prospectPlan, callStatus, type PlanLead,
} from '../../frontend/lib/crm/abmCadence';

// Two rows copied from a real get_sequence_recipients reply (sequence 16299).
const OPPORA = `campaign:
  id: 16299
filter: all
recipients[2]{name,title,company,email,linkedin_url,status,stopped_reason,current_step,next_action_at,park_reason,email_sent,opened,clicked,bounced,linkedin_message_sent,inmail_sent,linkedin_actions,connection_status,has_replied,reply_status,reply_channel,last_activity,last_activity_at,sender_email}:
  Kedar G.,Co-Founder,Balisto Agritech,null,"https://www.linkedin.com/in/ACwAAAb90woB",waiting,null,Accepted the invite?,"2026-12-09T10:50:54.791989+00:00",null,false,false,false,false,false,false,"[send_connection]",pending,false,null,null,Send connection,"2026-12-09T10:19:23.869101+00:00",null
  Paramjyot Singh,"Managing Director, Strategy & Consulting, Accenture",Accenture,null,"https://www.linkedin.com/in/ACwAAATQohcB",waiting,null,"Day 1: connection request","2026-12-09T10:20:47.086892+00:00",null,false,false,false,false,false,false,"[]",not_sent,false,null,null,null,null,null
data_note: "x"`;

test('toonCells keeps commas inside quotes', () => {
    assert.deepEqual(toonCells('a,"b, c",d'), ['a', 'b, c', 'd']);
});

test('parseSequenceRecipients reads each person by column name', () => {
    const rows = parseSequenceRecipients(OPPORA);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0].actions, ['send_connection']);
    assert.equal(rows[0].connection, 'pending');
    assert.equal(rows[0].current_step, 'Accepted the invite?');
    assert.equal(rows[1].actions.length, 0);
    assert.equal(rows[1].connection, 'not_sent');
    assert.equal(rows[1].stopped_reason, null);
    assert.equal(rows[1].linkedin_url, 'https://www.linkedin.com/in/ACwAAATQohcB');
});

test('parseSequenceRecipients is empty for a reply with no table', () => {
    assert.deepEqual(parseSequenceRecipients('error: nope'), []);
});

test('leadHold tells a pause, a stop, a reply and a timeout apart', () => {
    assert.equal(leadHold({ stopped_at: null, stopped_reason: null }), null);
    assert.equal(leadHold({ stopped_at: 'x', stopped_reason: 'paused: busy (by A)' }), 'paused');
    assert.equal(leadHold({ stopped_at: 'x', stopped_reason: 'stopped: wrong person (by A)' }), 'stopped');
    assert.equal(leadHold({ stopped_at: 'x', stopped_reason: 'replied: interested' }), 'replied');
    assert.equal(leadHold({ stopped_at: 'x', stopped_reason: 'no reply through day 8' }), 'ended');
    assert.equal(holdNote('paused: busy (by A)'), 'busy (by A)');
});

test('a held lead is never a call, even a HOT one in the window', () => {
    const base = { score: 'HOT', stage: 'contacted', day: 4, has_phone: true, replied_at: null, called_at: null };
    assert.equal(callStatus(base)?.state, 'due');
    assert.equal(callStatus({ ...base, stopped_reason: 'paused: x' }), null);
    assert.equal(callStatus({ ...base, stopped_reason: 'stopped: x' }), null);
});

test('resume shifts the start by whole days paused', () => {
    assert.equal(pausedDays('2026-12-05T18:00:00Z', new Date('2026-12-09T03:00:00Z')), 4);
    assert.equal(pausedDays('2026-12-09T01:00:00Z', new Date('2026-12-09T23:00:00Z')), 0);
    assert.equal(shiftDate('2026-12-05', 4), '2026-12-09');
    assert.equal(shiftDate('2026-12-30', 3), '2027-01-02');
});

const lead = (over: Partial<PlanLead> = {}): PlanLead => ({
    score: 'HOT', phone: '919876543210', linkedin_url: 'https://www.linkedin.com/in/x', stage: 'contacted',
    sequence_start: '2026-12-05', stopped_at: null, stopped_reason: null, replied_at: null, called_at: null,
    wa_intro_sent_at: '2026-12-06T05:00:00Z', wa_followup_sent_at: null, wa_final_sent_at: null, ...over,
});
const NOW = new Date('2026-12-09T08:00:00Z'); // day 5
const LI = { actions: ['send_connection'], connection: 'pending', current_step: null, next_action_at: null, status: 'waiting', stopped_reason: null };

test('prospectPlan: day 5 HOT lead shows done and left', () => {
    const p = prospectPlan(lead(), LI, NOW);
    assert.equal(p.day, 5);
    const by = Object.fromEntries(p.steps.map((s) => [s.key, s.state]));
    assert.equal(by.li_invite, 'done');
    assert.equal(by.li_accept, 'upcoming');
    assert.equal(by.wa_intro, 'done');
    assert.equal(by.call, 'due');
    assert.equal(by.wa_followup, 'upcoming');
    assert.equal(p.done, 2);
});

test('prospectPlan: a paused lead holds what is left', () => {
    const p = prospectPlan(lead({ stopped_at: '2026-12-08T00:00:00Z', stopped_reason: 'paused: on leave' }), LI, NOW);
    assert.equal(p.hold, 'paused');
    const by = Object.fromEntries(p.steps.map((s) => [s.key, s.state]));
    assert.equal(by.wa_followup, 'held');
    assert.equal(by.call, 'held');
    assert.equal(by.wa_intro, 'done');
});

test('prospectPlan: no phone or COLD skips WhatsApp with a reason', () => {
    const p = prospectPlan(lead({ phone: null, wa_intro_sent_at: null }), null, NOW);
    const wa = p.steps.find((s) => s.key === 'wa_intro')!;
    assert.equal(wa.state, 'skipped');
    assert.match(wa.note, /mobile/);
    const cold = prospectPlan(lead({ score: 'COLD', wa_intro_sent_at: null }), null, NOW);
    assert.match(cold.steps.find((s) => s.key === 'wa_intro')!.note, /COLD/);
    assert.equal(cold.steps.find((s) => s.key === 'call')!.state, 'skipped');
});
