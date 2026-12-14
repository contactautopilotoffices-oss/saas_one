export type TranscriptWindow = { start: number; end: number; top: number; bottom: number };

export function transcriptWindow(
    itemCount: number,
    scrollTop: number,
    viewportHeight: number,
    measuredHeights: readonly (number | undefined)[],
    estimatedHeight = 48,
    overscan = 8,
): TranscriptWindow {
    // shortcut: offscreen rows use an estimated height; use indexed height caching if long-jump alignment proves inaccurate.
    const estimate = estimatedHeight > 0 ? estimatedHeight : 48;
    const overscanHeight = estimate * Math.max(0, overscan);
    const heightAt = (index: number) => {
        const measured = measuredHeights[index];
        return measured && measured > 0 ? measured : estimate;
    };
    const startBoundary = Math.max(0, scrollTop - overscanHeight);
    let start = 0;
    let top = 0;
    while (start < itemCount && top + heightAt(start) <= startBoundary) top += heightAt(start++);

    let end = start;
    let renderedHeight = 0;
    const endBoundary = Math.max(0, scrollTop) + Math.max(0, viewportHeight) + overscanHeight;
    while (end < itemCount && top + renderedHeight < endBoundary) renderedHeight += heightAt(end++);

    let totalHeight = top + renderedHeight;
    for (let index = end; index < itemCount; index++) totalHeight += heightAt(index);
    return { start, end, top, bottom: Math.max(0, totalHeight - top - renderedHeight) };
}

export function transcriptOffset(index: number, measuredHeights: readonly (number | undefined)[], estimatedHeight = 48): number {
    const estimate = estimatedHeight > 0 ? estimatedHeight : 48;
    let offset = 0;
    for (let i = 0; i < index; i++) {
        const height = measuredHeights[i];
        offset += height && height > 0 ? height : estimate;
    }
    return offset;
}

export function taskSwipeAction(deltaX: number, deltaY: number, threshold = 110): 'send' | 'delete' | null {
    if (Math.abs(deltaX) < threshold || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) return null;
    return deltaX < 0 ? 'send' : 'delete';
}
