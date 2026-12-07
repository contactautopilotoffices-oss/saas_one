import type { CSSProperties } from 'react';

const EDGES = ['top', 'right', 'bottom', 'left'] as const;
type Edge = typeof EDGES[number];
export type EchoDock = { edge: Edge; offset: number };
export const ECHO_HOME: EchoDock = { edge: 'bottom', offset: 1 };
const GAP = 20;
const WIDTH = 160;
const HEIGHT = 56;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const across = (edge: Edge) => edge === 'top' || edge === 'bottom';

export function readEchoDock(value: EchoDock | undefined): EchoDock {
    return value && EDGES.includes(value.edge) && Number.isFinite(value.offset)
        ? { edge: value.edge, offset: clamp(value.offset) } : ECHO_HOME;
}

export function nearestEchoDock(x: number, y: number, width: number, height: number, zoom = 1): EchoDock {
    const distances = [y, width - x, height - y, x];
    const edge = EDGES[distances.indexOf(Math.min(...distances))];
    const horizontal = across(edge);
    const length = horizontal ? width : height;
    const half = (horizontal ? WIDTH : HEIGHT) * zoom / 2;
    const padding = GAP * zoom + half;
    return { edge, offset: clamp(((horizontal ? x : y) - padding) / Math.max(1, length - 2 * padding)) };
}

export function echoDockKey(dock: EchoDock, key: string, shift: boolean): EchoDock | null {
    const index = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].indexOf(key);
    if (index < 0) return null;
    const edge = EDGES[index];
    if (!shift) return edge === dock.edge ? dock : { edge, offset: 0.5 };
    if (across(edge) === across(dock.edge)) return null;
    return { ...dock, offset: clamp(dock.offset + (index === 0 || index === 3 ? -0.1 : 0.1)) };
}

export function echoDockLayout({ edge, offset }: EchoDock): { launcher: CSSProperties; popup: CSSProperties } {
    const inset = (side: Edge) => `max(${GAP}px, env(safe-area-inset-${side}, 0px))`;
    const viewportWidth = 'calc(100vw / var(--app-zoom, 1))';
    const viewportHeight = 'calc(100dvh / var(--app-zoom, 1))';
    const left = inset('left');
    const top = inset('top');
    const right = inset('right');
    const bottom = inset('bottom');
    const roomX = `calc(${viewportWidth} - ${left} - ${right})`;
    const launcherLeft = `calc(${left} + max(0px, ${roomX} - ${WIDTH}px) * ${offset})`;
    const launcherTop = `calc(${top} + max(0px, ${viewportHeight} - ${top} - ${bottom} - ${HEIGHT}px) * ${offset})`;
    const horizontal = across(edge);
    const popupWidth = `min(320px, ${roomX})`;
    const popupStart = `clamp(0px, ${launcherLeft} + (${WIDTH}px - ${popupWidth}) / 2 - ${left}, ${roomX} - ${popupWidth})`;
    const below = edge === 'top' || (!horizontal && offset <= 0.5);
    return {
        launcher: { [edge]: inset(edge), ...(horizontal ? { left: launcherLeft } : { top: launcherTop }), width: WIDTH, height: HEIGHT },
        popup: { width: popupWidth, ...(horizontal ? { left: `calc(${left} + ${popupStart} - ${launcherLeft})` } : { [edge]: 0 }),
            [below ? 'top' : 'bottom']: 'calc(100% + 12px)' },
    };
}
