import type { CandidateLink, CandidateLinkPurpose, db } from "@harly/db";

import type { CandidateLinkState } from "../service";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type CandidateLinkView = {
  title: string;
  body: string;
  note?: string;
  /** Button label. On a valid link it redeems; otherwise it asks for a new one. */
  submit?: string;
  /** Sent back with the button, so that redeeming can check what was shown. */
  hidden?: Record<string, string>;
  /** Fields the page asks for before the button. */
  form?: "survey";
  /** A way on that changes nothing. */
  action?: { href: string; label: string };
  /** Redeeming signs this candidate in: the page warns whoever is signed in as someone else. */
  signsIn?: { candidateId: string };
};

export type CandidateLinkOutcome = {
  /** The session is started once the link is spent. */
  signIn?: { candidateId: string; workspaceId: string };
  /** A path built here, never from the request. Default: the link's own page. */
  redirectTo?: string;
  /** Set on the redirect, `httpOnly`: what the browser that spent the link may do next. */
  cookie?: { name: string; value: string; maxAge: number };
  /** Runs once the link is spent and the change committed. */
  after?: () => Promise<void>;
};

export type CandidateLinkPurposeHandler<Prepared = unknown> = {
  purpose: CandidateLinkPurpose;
  /** Opening the link: no writes. Null shows the same page as an unknown link. */
  describe(link: CandidateLink, state: CandidateLinkState): Promise<CandidateLinkView | null>;
  /**
   * What redeeming needs from outside the transaction (settings, providers),
   * read before it opens. Null refuses.
   */
  prepare(link: CandidateLink, form: FormData): Promise<Prepared | null>;
  /**
   * Runs in the transaction that spent the link, and may only use `tx`: asking
   * the pool for a second connection here deadlocks under load. Null refuses
   * and keeps the link unspent.
   */
  redeem(tx: Tx, link: CandidateLink, prepared: Prepared): Promise<CandidateLinkOutcome | null>;
  /** Spending one link leaves the candidate's other links of this purpose alone: each is about something else. */
  keepSiblings?: boolean;
  /** Sends a replacement for a used or expired link. Silent. */
  renew?(link: CandidateLink): Promise<void>;
};

/**
 * Thrown by `prepare` or `redeem` when something outside did not answer: the
 * link stays unspent and its page asks to try again.
 */
export class CandidateLinkBusy extends Error {}

export const defineLinkPurpose = <Prepared>(handler: CandidateLinkPurposeHandler<Prepared>) =>
  handler as CandidateLinkPurposeHandler;
