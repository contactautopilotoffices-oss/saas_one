'use client';
// Loads full case details for the few people a view shows (joining this week, first 60 days, probation), four at a time.
import { useEffect, useState } from 'react';
import type { WorkflowCase } from '../OnboardingCaseForms';

export function useCaseDetails(base: string, ids: string[], refresh: number) {
  const [map, setMap] = useState<Record<string, WorkflowCase | null>>({});
  const key = ids.join(',');
  useEffect(() => {
    const controller = new AbortController(), queue = key ? key.split(',') : [];
    async function worker() {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const current = id;
        try {
          const res = await fetch(base + '&id=' + encodeURIComponent(current), { cache: 'no-store', signal: controller.signal });
          const data = res.ok ? await res.json() : null;
          if (!controller.signal.aborted) setMap((m) => ({ ...m, [current]: data }));
        } catch {
          if (!controller.signal.aborted) setMap((m) => ({ ...m, [current]: null }));
        }
      }
    }
    void Promise.all(Array.from({ length: 4 }, worker));
    return () => controller.abort();
  }, [base, key, refresh]);
  return map;
}
