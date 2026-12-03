'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { Receipt } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { SHELL_ICON_CLASS, shellItemClass, shellLabelClass } from '@/frontend/components/layout/shell/shellLook';

export default function ReimbursementsNavLink({
    onNavigate,
    shell = false,
    rail = false,
}: {
    onNavigate?: () => void;
    shell?: boolean;
    rail?: boolean;
} = {}) {
    const pathname = usePathname();
    const params = useParams();
    const { membership } = useAuth();

    const org = typeof params?.orgId === 'string'
        ? params.orgId
        : membership?.properties?.find((p) => p.id === params?.propertyId)?.organization_id || membership?.org_id;

    if (!org) return null;

    const href = `/${org}/accounts/reimbursements`;
    const active = !!pathname?.startsWith(href);

    if (shell) {
        return (
            <Link
                href={href}
                onClick={() => onNavigate?.()}
                aria-current={active ? 'page' : undefined}
                title={rail ? 'Reimbursements' : undefined}
                className={shellItemClass(active, rail)}
            >
                <Receipt className={SHELL_ICON_CLASS} />
                <span className={shellLabelClass(rail)}>Reimbursements</span>
            </Link>
        );
    }

    return (
        <Link
            href={href}
            onClick={() => onNavigate?.()}
            className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-bold transition-all ${
                active ? 'bg-primary text-white shadow-sm' : 'text-text-secondary hover:bg-surface-elevated hover:text-text-primary'
            }`}
        >
            <Receipt className="w-4 h-4" />
            Reimbursements
        </Link>
    );
}
