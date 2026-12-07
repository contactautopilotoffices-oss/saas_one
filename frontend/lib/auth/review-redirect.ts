const REVIEW_FORM = /^\/api\/(?:candidates\/scorecards|recruitment\/(?:candidate-approval|requisitions\/act|offers\/act))\/[A-Za-z0-9_-]+\/?(?:\?[^\r\n#]*)?$/;

export function reviewReturnPath(value: unknown): string | null {
    if (value === '/my-exit') return value;
    return typeof value === 'string' && REVIEW_FORM.test(value) ? value : null;
}
