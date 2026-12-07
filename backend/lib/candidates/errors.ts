export class CandidateActionError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
