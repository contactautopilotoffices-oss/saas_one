'use client';
import { FileText, ReceiptText, MessageSquareText, Pencil, RotateCcw, Check, X, Upload, Trash2, Clock } from 'lucide-react';
import { inr } from '@/frontend/lib/pettyCash/roles';
import { pettyCashDate, type Expense } from './workflowTypes';
export default function ExpenseTable({ expenses, org, showRequest = true, onOpen, onReview, onCorrect, onAddBill, onWithdraw, onEdit, busy = false }: {
    expenses: Expense[]; org: string; showRequest?: boolean; onOpen?: (id: string) => void;
    onReview?: (id: string, status: 'accepted' | 'rejected') => void; onCorrect?: (expense: Expense) => void;
    /** Opens the add-bill form for an expense saved as "bill pending". */
    onAddBill?: (expense: Expense) => void;
    onWithdraw?: (expense: Expense) => void; onEdit?: (expense: Expense) => void; busy?: boolean;
}) {
    if (!expenses.length) return <div className="pc-empty"><ReceiptText size={24} /><h3>No expenses recorded</h3><p>Record any amount up to the remaining cash. Add bills or receipts if available.</p></div>;
    return <div className="pc-table-wrap"><table aria-label="Expense history" className="min-w-[850px]">
        <thead><tr>{['Expense date', ...(showRequest ? ['Request & Property'] : []), 'Mode', 'Payee / purpose', 'Category', 'Amount', 'Payment', 'Bills / receipts / proofs', 'Review', ...(onOpen ? ['Details'] : [])].map(heading => <th key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{expenses.map(expense => <tr key={expense.id}>
            <td className="whitespace-nowrap"><time dateTime={expense.expense_date.slice(0, 10)}>{pettyCashDate(expense.expense_date)}</time></td>
            {showRequest && <td className="whitespace-nowrap"><span className="block pc-mono text-[13px]">{expense.request?.request_no || '—'}</span><span className="pc-l2">{expense.property?.name || '—'}</span></td>}
            <td className="whitespace-nowrap">
                <span className={`text-[13px] ${expense.spend_mode === 'Client' ? 'text-amber-700 dark:text-amber-400' : 'text-text-secondary'}`}>
                    {expense.spend_mode || 'Operation'}
                </span>
            </td>
            <td className="min-w-44 max-w-xs">
                <p className="font-medium break-words">{expense.vendor}</p>
                <p className="mt-0.5 text-xs text-text-secondary break-words">{expense.description}</p>
                {onEdit && (expense.review_status === 'pending' || expense.review_status === 'rejected') && (
                    <button
                        type="button"
                        onClick={() => onEdit(expense)}
                        disabled={busy}
                        className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-primary transition-colors cursor-pointer whitespace-nowrap"
                        title="Edit description or category"
                    >
                        <Pencil size={10} /> Edit
                    </button>
                )}
            </td>
            <td>
                <div className="flex items-center gap-1.5">
                    <span className="inline-flex rounded-full border border-border bg-[var(--surface-elevated)] px-2.5 py-0.5 text-xs text-text-secondary">{expense.category}</span>
                    {onEdit && (expense.review_status === 'pending' || expense.review_status === 'rejected') && (
                        <button
                            type="button"
                            onClick={() => onEdit(expense)}
                            disabled={busy}
                            className="p-1 rounded-md text-slate-400 hover:text-primary hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            title="Edit category or description"
                            aria-label={`Edit category for ${expense.description}`}
                        >
                            <Pencil size={11} />
                        </button>
                    )}
                </div>
            </td><td className="font-semibold whitespace-nowrap tabular-nums">{inr(expense.amount)}</td>
            <td><p>{expense.payment_mode}</p>{expense.payment_ref && <p className="text-xs text-text-secondary mt-1 break-words">{expense.payment_ref}</p>}</td>
            <td className="min-w-36 max-w-56">
                <div className="space-y-1.5">
                    {expense.bill_pending && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20">
                            <Clock size={11} /> Bill pending
                        </span>
                    )}
                    {expense.no_bill_reason && !expense.bill_pending && (
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${
                            expense.documents?.length
                                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20'
                                : 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20'
                        }`}>
                            <MessageSquareText size={11} /> {expense.documents?.length ? 'Chat / Approval Proof' : 'No Bill Declared'}
                        </span>
                    )}
                    {expense.documents?.length ? (
                        expense.documents.map(bill => (
                            <a
                                key={bill.id}
                                className="flex items-start gap-1.5 text-primary-dark underline underline-offset-2 text-xs"
                                href={`/api/petty-cash/documents/${bill.id}/download?org_id=${org}`}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {expense.no_bill_reason ? (
                                    <MessageSquareText size={13} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                ) : (
                                    <FileText size={13} className="shrink-0 mt-0.5" />
                                )}
                                <span className="break-all">{bill.file_name}{bill.superseded_by ? ' (replaced)' : ''}</span>
                            </a>
                        ))
                    ) : !expense.no_bill_reason && !expense.bill_pending ? (
                        <span className="text-xs text-text-secondary">No bill attached</span>
                    ) : null}
                    {expense.no_bill_reason && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 italic break-words leading-tight">
                            Reason: {expense.no_bill_reason}
                        </p>
                    )}
                </div>
            </td>
            <td className="min-w-[160px]">
                <span className="pc-status capitalize" data-status={expense.review_status}>{expense.review_status.replaceAll('_', ' ')}</span>
                {expense.review_remarks && <p className="text-xs text-text-secondary mt-1 max-w-48 break-words leading-snug">{expense.review_remarks}</p>}
                {onReview && expense.review_status !== 'withdrawn' && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        {expense.review_status !== 'accepted' && expense.bill_pending && (
                            <span className="text-[11px] text-amber-700 dark:text-amber-400" title="Accept once the bill is added">Waiting for bill</span>
                        )}
                        {expense.review_status !== 'accepted' && !expense.bill_pending && (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => onReview(expense.id, 'accepted')}
                                className="pc-tlink !text-emerald-700 dark:!text-emerald-400 inline-flex items-center gap-1 disabled:opacity-40"
                                title={expense.no_bill_reason ? (expense.documents?.length ? 'Accept proof' : 'Accept declaration') : (expense.documents?.length ? 'Accept bill' : 'Accept expense')}
                            >
                                <Check size={11} className="stroke-[2.5] shrink-0" />
                                <span>{expense.no_bill_reason ? (expense.documents?.length ? 'Accept proof' : 'Accept declaration') : (expense.documents?.length ? 'Accept bill' : 'Accept expense')}</span>
                            </button>
                        )}
                        {expense.review_status !== 'rejected' && (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => onReview(expense.id, 'rejected')}
                                className="pc-tlink pc-bad inline-flex items-center gap-1 disabled:opacity-40"
                                title={expense.documents?.length ? 'Reject proof' : 'Reject expense'}
                            >
                                <X size={11} className="stroke-[2.5] shrink-0" />
                                <span>{expense.documents?.length ? 'Reject proof' : 'Reject expense'}</span>
                            </button>
                        )}
                    </div>
                )}
                {onAddBill && expense.bill_pending && (expense.review_status === 'pending' || expense.review_status === 'rejected') && (
                    <div className="mt-1">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => onAddBill(expense)}
                            className="pc-tlink inline-flex items-center gap-1 disabled:opacity-40"
                            title="Upload the bill for this expense"
                        >
                            <Upload size={11} className="shrink-0" />
                            <span>Add bill</span>
                        </button>
                    </div>
                )}
                {onCorrect && expense.review_status === 'rejected' && !expense.bill_pending && (
                    <div className="mt-1">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => onCorrect(expense)}
                            className="pc-tlink inline-flex items-center gap-1 disabled:opacity-40"
                            title="Replace proof document"
                        >
                            <Upload size={11} className="shrink-0" />
                            <span>Replace proof</span>
                        </button>
                    </div>
                )}
                {onWithdraw && (expense.review_status === 'pending' || expense.review_status === 'rejected') && (
                    <div className="mt-1">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => onWithdraw(expense)}
                            className={`pc-tlink inline-flex items-center gap-1 disabled:opacity-40 ${expense.review_status === 'pending' ? 'pc-warn' : 'pc-bad'}`}
                            title={expense.review_status === 'pending' ? 'Revert this transaction to restore balance' : 'Withdraw this rejected expense'}
                        >
                            {expense.review_status === 'pending' ? <RotateCcw size={11} className="shrink-0" /> : <Trash2 size={11} className="shrink-0" />}
                            <span>{expense.review_status === 'pending' ? 'Revert transaction' : 'Withdraw expense'}</span>
                        </button>
                    </div>
                )}
            </td>
            {onOpen && <td className="text-right"><button type="button" className="pc-tlink" disabled={busy} aria-label={`View ${expense.request?.request_no || 'request'} and proofs`} onClick={() => onOpen(expense.request_id)}>View request</button></td>}
        </tr>)}</tbody>
    </table></div>;
}
