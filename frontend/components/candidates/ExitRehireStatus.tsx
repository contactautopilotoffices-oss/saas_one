'use client';
import { useEffect, useState } from 'react';
export function ExitRehireStatus({ org, candidate }: { org: string; candidate: string }) {
  const lookup = org + '/' + candidate;
  const [value, setValue] = useState<
    { candidate: string; rows: { eligibility: string; reason: string; exitDate: string }[] } | null
  >(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const ctl = new AbortController();
    fetch('/api/hr/exits?org=' + encodeURIComponent(org) + '&alumni=' + encodeURIComponent(candidate), {
      signal: ctl.signal,
      cache: 'no-store',
    })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const rows = await r.json();
        if (!ctl.signal.aborted) setValue({ candidate: lookup, rows });
      }).catch(() => {
        if (!ctl.signal.aborted) setFailed(lookup);
      });
    return () => ctl.abort();
  }, [org, candidate, lookup]);
  if (value?.candidate !== lookup) return failed === lookup ? <span>Rehire history unavailable</span> : null;
  return (
    <>
      {value.rows.map((r) => (
        <span className='rounded-md border px-2 py-1 text-xs' key={r.exitDate + r.eligibility}>
          Previous exit · {r.exitDate} · {r.eligibility} · {r.reason}
        </span>
      ))}
    </>
  );
}
