const REVIEW_FORM = /^\/api\/(?:candidates\/scorecards|recruitment\/(?:candidate-approval|requisitions\/act|offers\/act))\/[A-Za-z0-9_-]+\/?(?:\?[^\r\n#]*)?$/;

export function reviewReturnPath(value: unknown): string | null {
    if (typeof value === 'string' && /^\/interview-brief\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return value;
    if (value === '/my-exit') return value;
    return typeof value === 'string' && REVIEW_FORM.test(value) ? value : null;
}
