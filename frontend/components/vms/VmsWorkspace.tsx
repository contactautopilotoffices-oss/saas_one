'use client';

/**
 * Tabs around the existing visitor log. "Visitor log" is the unchanged legacy screen;
 * the other tabs appear only for people who can use them (the server checks again).
 */
import React, { useEffect, useState } from 'react';
import { ClipboardList, MonitorSmartphone, CalendarClock, Settings2 } from 'lucide-react';
import { api } from './vmsApi';
import VmsReceptionDesk from './VmsReceptionDesk';
import VmsInvitations from './VmsInvitations';
import VmsSettingsPanel from './VmsSettingsPanel';

type Section = 'log' | 'desk' | 'invites' | 'settings';
type Level = 'admin' | 'reception' | 'host' | 'none';

interface Info {
    level: Level;
    can_edit: boolean;
    settings: { journeys: { pre_registration: boolean } };
}

export default function VmsWorkspace({ propertyId, log }: { propertyId: string; log: React.ReactNode }) {
    const [section, setSection] = useState<Section>('log');
    const [info, setInfo] = useState<Info | null>(null);

    useEffect(() => {
        let alive = true;
        api<Info>(`/api/vms/${propertyId}/settings`).then(d => { if (alive) setInfo(d); }).catch(() => { if (alive) setInfo(null); });
        return () => { alive = false; };
    }, [propertyId]);

    const staff = info?.level === 'admin' || info?.level === 'reception';
    const tabs: Array<{ id: Section; label: string; icon: React.ElementType; show: boolean }> = [
        { id: 'log', label: 'Visitor log', icon: ClipboardList, show: true },
        { id: 'desk', label: 'Reception desk', icon: MonitorSmartphone, show: staff },
        { id: 'invites', label: 'Invitations', icon: CalendarClock, show: !!info && (staff || !!info.settings?.journeys?.pre_registration) },
        { id: 'settings', label: 'Settings', icon: Settings2, show: !!info?.can_edit },
    ];
    const visible = tabs.filter(t => t.show);

    return (
        <div className="space-y-6">
            {visible.length > 1 && (
                <div role="tablist" aria-label="Visitor management" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-slate-100 p-1">
                    {visible.map(t => {
                        const Icon = t.icon;
                        const active = section === t.id;
                        return (
                            <button
                                key={t.id}
                                role="tab"
                                aria-selected={active}
                                onClick={() => setSection(t.id)}
                                className={`flex min-h-[40px] items-center gap-2 px-4 rounded-xl text-sm whitespace-nowrap transition-colors ${active ? 'bg-white font-bold text-slate-900 shadow-sm' : 'font-semibold text-slate-600 hover:text-slate-900'}`}
                            >
                                <Icon className="w-4 h-4" />
                                {t.label}
                            </button>
                        );
                    })}
                </div>
            )}
            {section === 'log' && log}
            {section === 'desk' && <VmsReceptionDesk propertyId={propertyId} />}
            {section === 'invites' && <VmsInvitations propertyId={propertyId} isStaff={staff} />}
            {section === 'settings' && <VmsSettingsPanel propertyId={propertyId} />}
        </div>
    );
}
