/**
 * ECHO, the Recruitment assistant (owner 2026-11-30): what one turn sends and gets back. Shared by the route
 * (app/api/candidates/assistant) and the workspace drawer, so it holds types and constants only.
 */

/** The tools a turn can run. The model picks one of these names; it never supplies anything else that is executed. */
export const ECHO_TOOLS = ["brief", "open_view", "open_record", "find_candidates", "prepare_interview", "explain_stall", "policy", "unsupported"] as const;
export type EchoTool = (typeof ECHO_TOOLS)[number];

/** Screens ECHO may open. "interviews" and "scorecards" are parts of Home. Settings is left out: it needs its own permission. */
export const ECHO_VIEWS = ["home", "interviews", "scorecards", "search", "requisitions", "positions", "pipeline", "offers", "candidates", "resumes", "email", "outreach", "sheets", "dashboard"] as const;
export type EchoView = (typeof ECHO_VIEWS)[number];

export const ECHO_KINDS = ["candidate", "position", "offer"] as const;
export type EchoKind = (typeof ECHO_KINDS)[number];

/** What the model returns, and what a clarification choice sends back: one registered tool and its checked arguments. */
export interface EchoRoute {
  tool: EchoTool;
  view: EchoView | null;
  kind: EchoKind | null;
  name: string | null;
  useSelected: boolean;
  query: string | null;
}

/** Who and what the conversation is about. The ids are checked against the organisation again on every turn. */
export interface EchoContext {
  candidate?: { applicationId: string; name: string };
  position?: { id: string; title: string };
}

export interface EchoNav {
  view: EchoView;
  applicationId?: string;
  positionId?: string;
}

export interface EchoSource {
  kind: "candidate" | "position" | "interview" | "scorecard" | "offer" | "policy" | "jd" | "resume" | "note";
  title: string;
  detail?: string;
  quote?: string;
  open?: EchoNav;
}

export interface EchoReply {
  tool: EchoTool;
  /** Everything, for the screen. */
  display: string;
  /** What may be read aloud: the signed-in person's greeting, counts and times. Candidate names stay on screen. */
  spoken: string;
  /** The server's signature over `spoken` for this person: the speak route voices nothing else. Absent when the server has no signing key. */
  spokenSig?: string;
  /** Labelled lists under the text, e.g. "Suggested questions". */
  sections?: { heading: string; items: string[] }[];
  sources: EchoSource[];
  links?: { label: string; nav: EchoNav }[];
  /** A screen to open now (only the two "open" tools set it). */
  navigate?: EchoNav;
  /** More than one match: the user picks, and the pick is sent back as `resume`. */
  choices?: { label: string; detail?: string; resume: EchoRoute; context: EchoContext }[];
  /** The context for the next turn, when this one settled who or what is meant. */
  selection?: EchoContext;
  /** A source could not be read: nothing here is a count of zero. */
  unavailable?: boolean;
}

export interface EchoTurn {
  role: "user" | "assistant";
  content: string;
}

/** The label ECHO's spoken lines are signed under (backend/lib/voice/answerSignature.ts). */
export const ECHO_VOICE_SCOPE = "echo";
/** A recorded request: 30 seconds of speech is well under this. */
export const ECHO_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const ECHO_MAX_TEXT = 500;
export const ECHO_MAX_HISTORY = 6;
