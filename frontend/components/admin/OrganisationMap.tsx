'use client';

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgPerson } from '@/backend/lib/candidates/org-workflow';

import { initials, stageFill } from '../recruitment/workspace/hub-ui';
type Props = {
  people: OrgPerson[];
  selected: string | null;
  onSelect: (id: string) => void;
  grants: Set<string>;
  departments: string[];
  mode: 'Constellation' | 'Teams' | 'Reporting tree';
};

function layout(people: OrgPerson[], expanded: Set<string>) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const children = new Map<string, OrgPerson[]>();
  for (const p of people)
    if (p.manager_id && byId.has(p.manager_id)) {
      const siblings = children.get(p.manager_id) ?? [];
      siblings.push(p);
      children.set(p.manager_id, siblings);
    }
  const positions = new Map<string, { x: number; y: number }>();
  const visited = new Set<string>();
  let leaf = 0,
    depth = 0;
  function place(p: OrgPerson, level: number): number {
    visited.add(p.id);
    depth = Math.max(depth, level);
    const xs = [];
    if (level === 0 || expanded.has(p.id))
      for (const child of children.get(p.id) ?? []) if (!visited.has(child.id)) xs.push(place(child, level + 1));
    const x = xs.length ? (xs[0] + xs[xs.length - 1]) / 2 : 106 + leaf++ * 196;
    positions.set(p.id, { x, y: 44 + level * 95 });
    return x;
  }
  for (const p of people) if ((!p.manager_id || !byId.has(p.manager_id)) && !visited.has(p.id)) place(p, 0);
  if (!positions.size && people.length) place(people[0], 0);
  return { positions, children, width: Math.max(360, leaf * 196 + 30), height: 110 + depth * 95 };
}

function OrganisationMap({ people, selected, onSelect, grants, mode, departments }: Props) {
  const colors = useMemo(() => new Map(departments.map((name, index) => [name, stageFill(index)])), [departments]);
  const colorOf = (p: OrgPerson) => colors.get(p.department ?? '') ?? stageFill(0);
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(new Set<string>());
  const viewport = useRef<HTMLDivElement>(null);
  const teams = useMemo(() => {
    const groups = new Map<string, OrgPerson[]>();
    for (const p of people) {
      const k = p.department || 'Unassigned';
      const team = groups.get(k) ?? [];
      team.push(p);
      groups.set(k, team);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b));
  }, [people]);
  const tree = useMemo(
    () => (mode === 'Reporting tree' ? layout(people, expanded) : null),
    [people, mode, expanded],
  );
  useLayoutEffect(() => {
    if (mode === 'Reporting tree' && viewport.current)
      viewport.current.scrollLeft = (viewport.current.scrollWidth - viewport.current.clientWidth) / 2;
  }, [mode]);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 640px)');
    const resize = () => setCompact(media.matches);
    resize();
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const cols = Math.min(compact ? 2 : 3, teams.length);
  const locations = useMemo(() => {
    const points = new Map<string, { x: number; y: number }>();
    teams.forEach(([, staff], i) =>
      staff.forEach((p, j) => {
        const r = staff.length === 1 ? 0 : 58 * Math.sqrt((j + 0.5) / staff.length),
          theta = j * 2.39996;
        points.set(p.id, {
          x: (i % cols) * 210 + 105 + r * Math.cos(theta),
          y: Math.floor(i / cols) * 185 + 78 + r * Math.sin(theta),
        });
      }),
    );
    return points;
  }, [teams, cols]);
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  if (!people.length)
    return (
      <p className="grid min-h-64 place-items-center text-sm text-text-secondary">
        No employees match these filters.
      </p>
    );
  const personButton = (p: OrgPerson) => (
    <button
      key={p.id}
      type="button"
      onClick={() => onSelect(p.id)}
      aria-pressed={selected === p.id}
      className={
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors motion-reduce:transition-none ' +
        (selected === p.id ? 'bg-primary/10 text-primary' : 'hover:bg-surface-elevated')
      }
    >
      <span
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-bold"
        style={{ background: colorOf(p)[0], color: colorOf(p)[1] }}
      >
        {initials(p.name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{p.name}</span>
        <span className="block truncate text-xs text-text-secondary">{p.designation || p.code}</span>
      </span>
      {p.user_id && grants.has(p.user_id) && (
        <span
          aria-label="Can raise hiring requests"
          title="Can raise hiring requests"
          className="size-2 rounded-full bg-emerald-500"
        />
      )}
    </button>
  );
  if (mode === 'Teams')
    return (
      <div className="grid max-h-[580px] content-start gap-3 overflow-auto p-4 sm:grid-cols-2">
        {teams.map(([department, team]) => (
          <section key={department} className="rounded-2xl border border-border bg-surface p-3 shadow-sm">
            <h3
              className="mb-2 flex items-center gap-2 rounded-xl px-2.5 py-2 text-sm font-bold"
              style={{ background: colorOf(team[0])[0] + '21' }}
            >
              <i className="size-2.5 rounded-full" style={{ background: colorOf(team[0])[0] }} />
              {department}
              <span className="ml-auto text-xs text-text-tertiary">{team.length}</span>
            </h3>
            {[
              ...team.reduce((groups, p) => {
                const k = p.manager_id ?? '';
                const members = groups.get(k) ?? [];
                members.push(p);
                return groups.set(k, members);
              }, new Map<string, OrgPerson[]>()),
            ].map(([manager, staff]) => (
              <div key={manager} className="mt-2">
                <div className="mb-1 border-t border-border pt-2 text-xs text-text-secondary">
                  {manager ? 'Reports to ' + (names.get(manager) || 'manager outside this view') : 'Top level'}
                </div>
                {staff?.map(personButton)}
              </div>
            ))}
          </section>
        ))}
      </div>
    );
  if (tree)
    return (
      <div className="relative">
        <div className="absolute right-3 top-2 z-10 flex rounded-lg border border-border bg-surface shadow-sm">
          <button
            aria-label="Zoom out"
            className="px-3 py-1"
            onClick={() => setZoom((z) => Math.max(0.45, z - 0.15))}
          >
            −
          </button>
          <button aria-label="Reset zoom" className="min-w-12 text-xs tabular-nums" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            aria-label="Zoom in"
            className="px-3 py-1"
            onClick={() => setZoom((z) => Math.min(1.6, z + 0.15))}
          >
            +
          </button>
        </div>
        <div ref={viewport} className="h-[480px] overflow-auto pt-10" aria-label="Reporting hierarchy">
          <div style={{ width: tree.width * zoom, height: tree.height * zoom }}>
            <div
              className="relative origin-top-left"
              style={{ width: tree.width, height: tree.height, transform: 'scale(' + zoom + ')' }}
            >
              <svg
                aria-hidden="true"
                width={tree.width}
                height={tree.height}
                className="pointer-events-none absolute inset-0 text-border"
              >
                {people.map((p) => {
                  const a = tree.positions.get(p.manager_id || ''),
                    b = tree.positions.get(p.id)!;
                  return (
                    a &&
                    b && (
                      <path
                        key={p.id}
                        fill="none"
                        stroke={colorOf(p)[0]}
                        strokeOpacity=".65"
                        strokeWidth="2"
                        d={`M${a.x},${a.y + 24} V${b.y - 42} H${b.x} V${b.y - 24}`}
                      />
                    )
                  );
                })}
              </svg>
              {people.map((p) => {
                const pos = tree.positions.get(p.id);
                if (!pos) return null;
                const count = tree.children.get(p.id)?.length ?? 0;
                return (
                  <div
                    key={p.id}
                    className="absolute w-44 rounded-xl border border-border bg-surface shadow-sm"
                    style={{ left: pos.x - 88, top: pos.y - 24, borderTop: '3px solid ' + colorOf(p)[0] }}
                  >
                    {personButton(p)}
                    {count > 0 && p.manager_id && (
                      <button
                        type="button"
                        aria-label={'Toggle reports for ' + p.name}
                        aria-expanded={expanded.has(p.id)}
                        className="w-full rounded-b-xl border-t border-border py-1 text-[10px] font-semibold text-primary hover:bg-primary/5"
                        onClick={() =>
                          setExpanded((prev) => {
                            const next = new Set(prev);
                            if (next.has(p.id)) next.delete(p.id);
                            else next.add(p.id);
                            return next;
                          })
                        }
                      >
                        {expanded.has(p.id) ? '−' : '+'} {count} direct {count === 1 ? 'report' : 'reports'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  return (
    <div className="max-h-[520px] overflow-auto p-3">
      <svg
        role="group"
        aria-label="Employee constellation by department"
        viewBox={`0 0 ${cols * 210} ${Math.ceil(teams.length / cols) * 185}`}
        className="mx-auto block max-h-[480px] w-full min-w-[300px]"
      >
        {people.map((p) => {
          const a = locations.get(p.id),
            b = locations.get(p.manager_id || '');
          return (
            a &&
            b && (
              <line
                key={p.id}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="currentColor"
                opacity={selected === p.id || selected === p.manager_id ? 0.4 : 0.12}
                strokeWidth="1"
              />
            )
          );
        })}
        {teams.map(([team, staff], i) => {
          const x = (i % cols) * 210 + 105,
            y = Math.floor(i / cols) * 185 + 78,
            [color, ink] = colorOf(staff[0]);
          return (
            <g key={team}>
              <circle
                cx={x}
                cy={y}
                r="68"
                fill={color}
                stroke={color}
                strokeDasharray="2 4"
                strokeWidth="1"
                strokeOpacity=".65"
                fillOpacity=".1"
              />
              {staff.map((p) => {
                const point = locations.get(p.id)!,
                  active = p.id === selected;
                return (
                  <g
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    aria-label={p.name}
                    aria-pressed={active}
                    className="cursor-pointer outline-offset-2"
                    onClick={() => onSelect(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(p.id);
                      }
                    }}
                  >
                    <title>
                      {p.name} · {p.designation}
                    </title>
                    {active && (
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={Math.min(14, 54 / Math.sqrt(staff.length)) + 4}
                        fill="none"
                        stroke={color}
                        strokeWidth="2"
                      />
                    )}
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={Math.min(14, 54 / Math.sqrt(staff.length))}
                      fill={color}
                      stroke="var(--surface)"
                      strokeWidth={1.5}
                    />
                    {staff.length <= 35 && (
                      <text
                        x={point.x}
                        y={point.y}
                        dy=".35em"
                        textAnchor="middle"
                        fontSize={Math.min(8, 30 / Math.sqrt(staff.length))}
                        fontWeight="700"
                        fill={ink}
                        pointerEvents="none"
                      >
                        {initials(p.name)}
                      </text>
                    )}
                  </g>
                );
              })}
              <text x={x} y={y + 86} textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">
                {team} · {staff.length}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
export default memo(OrganisationMap);
