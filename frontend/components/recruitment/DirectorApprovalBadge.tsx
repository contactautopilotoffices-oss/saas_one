'use client';
import { useEffect, useState } from 'react';
import { api, qs } from '../candidates/api';
export function DirectorApprovalBadge({ orgId }: { orgId: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setCount(0);
    const refresh = async () => {
      const r = await api<{ count: number }>('/api/recruitment/director' + qs({ orgId, count: 1 }), {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setCount(r.ok ? r.data.count : 0);
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [orgId]);
  return count > 0 ? (
    <span
      className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900"
      aria-label={count + ' approvals assigned to you'}
    >
      {count}
    </span>
  ) : null;
}
