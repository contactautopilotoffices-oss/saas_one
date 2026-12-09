import type { SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_VALIDATION_AUTO_CLOSE_DAYS = 30;
const PAGE_SIZE = 1000;
const UPDATE_BATCH_SIZE = 100;

export interface PendingValidationTicketRow {
    id: string;
    ticket_number: string | null;
    title: string | null;
    property_id: string | null;
    organization_id: string | null;
    status: string | null;
    validation_status: string | null;
    resolved_at: string | null;
    updated_at: string | null;
    created_at: string | null;
}

export interface AutoCloseValidationResult {
    cutoffIso: string;
    checkedCount: number;
    eligibleCount: number;
    closedCount: number;
    eligibleTickets: PendingValidationTicketRow[];
    errors: string[];
}

/**
 * Determine whether a ticket in `pending_validation` has exceeded the validation window.
 * Uses `resolved_at` (when team completed the fix) and falls back to `updated_at`.
 */
export function isValidationTicketExpired(
    ticket: Pick<PendingValidationTicketRow, 'resolved_at' | 'updated_at'>,
    cutoffIso: string
): boolean {
    const referenceTimestamp = ticket.resolved_at || ticket.updated_at;
    if (!referenceTimestamp) return false;
    const referenceMs = Date.parse(referenceTimestamp);
    const cutoffMs = Date.parse(cutoffIso);
    if (Number.isNaN(referenceMs) || Number.isNaN(cutoffMs)) return false;
    return referenceMs < cutoffMs;
}

/**
 * Close `pending_validation` tickets whose completion age exceeds `maxAgeDays` (default 30).
 * Logs an activity entry per closed ticket.
 */
export async function closeExpiredPendingValidationTickets(
    adminSupabase: SupabaseClient,
    options: { dryRun?: boolean; maxAgeDays?: number; now?: Date } = {}
): Promise<AutoCloseValidationResult> {
    const maxAgeDays = options.maxAgeDays ?? DEFAULT_VALIDATION_AUTO_CLOSE_DAYS;
    const now = options.now ?? new Date();
    const nowIso = now.toISOString();
    const cutoffIso = new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();

    const allPending: PendingValidationTicketRow[] = [];
    let from = 0;

    while (true) {
        const { data, error } = await adminSupabase
            .from('tickets')
            .select('id, ticket_number, title, property_id, organization_id, status, validation_status, resolved_at, updated_at, created_at')
            .eq('status', 'pending_validation')
            .order('id')
            .range(from, from + PAGE_SIZE - 1);

        if (error) {
            throw new Error(`Failed to fetch pending_validation tickets: ${error.message}`);
        }

        const rows = (data || []) as PendingValidationTicketRow[];
        allPending.push(...rows);
        if (rows.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
    }

    const eligibleTickets = allPending.filter(t => isValidationTicketExpired(t, cutoffIso));

    if (options.dryRun || eligibleTickets.length === 0) {
        return {
            cutoffIso,
            checkedCount: allPending.length,
            eligibleCount: eligibleTickets.length,
            closedCount: 0,
            eligibleTickets,
            errors: [],
        };
    }

    let closedCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < eligibleTickets.length; i += UPDATE_BATCH_SIZE) {
        const batch = eligibleTickets.slice(i, i + UPDATE_BATCH_SIZE);
        const batchIds = batch.map(t => t.id);

        const { data: updatedRows, error: updateError } = await adminSupabase
            .from('tickets')
            .update({
                status: 'closed',
                updated_at: nowIso,
            })
            .in('id', batchIds)
            .eq('status', 'pending_validation')
            .or(`resolved_at.lt.${cutoffIso},and(resolved_at.is.null,updated_at.lt.${cutoffIso})`)
            .select('id');

        if (updateError) {
            errors.push(`Batch ${i / UPDATE_BATCH_SIZE + 1} update failed: ${updateError.message}`);
            continue;
        }

        const closedIds: string[] = (updatedRows || []).map((r: { id: string }) => r.id);
        closedCount += closedIds.length;

        if (closedIds.length > 0) {
            const activityRows = closedIds.map(ticketId => ({
                ticket_id: ticketId,
                user_id: null,
                action: 'auto_closed_validation_timeout',
                old_value: 'pending_validation',
                new_value: 'closed',
            }));

            const { error: logError } = await adminSupabase
                .from('ticket_activity_log')
                .insert(activityRows);

            if (logError) {
                errors.push(`Batch ${i / UPDATE_BATCH_SIZE + 1} activity log failed: ${logError.message}`);
            }
        }
    }

    return {
        cutoffIso,
        checkedCount: allPending.length,
        eligibleCount: eligibleTickets.length,
        closedCount,
        eligibleTickets,
        errors,
    };
}
