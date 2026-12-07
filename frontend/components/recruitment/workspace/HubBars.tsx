/**
 * A tiny chart of the last few days (owner 2026-11-30 revamp): the reels' dot matrix. Each day is a column of five
 * dots; the number of lit dots is the day's value against the busiest day. The values stay in the accessible label.
 */
export default function HubBars({ values, label, color = '#20b7d6' }: { values?: number[]; label: string; color?: string }) {
    if (!values?.length) return null;
    const peak = Math.max(1, ...values);
    return <span role="img" aria-label={`${label}: ${values.join(', ')}`} title={label} className="flex shrink-0 gap-[4px]">
        {values.map((n, i) => {
            const lit = n === 0 ? 0 : Math.max(1, Math.round((n / peak) * 5));
            return <span key={i} className="flex flex-col gap-[3px]">
                {[5, 4, 3, 2, 1].map(row => <span key={row} className="h-[5px] w-[5px] rounded-full" style={{ background: row <= lit ? color : 'var(--border)' }} />)}
            </span>;
        })}
    </span>;
}
