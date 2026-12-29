// The bounds the relay holds its rigs and viewers to. It will stand on the internet (after G10),
// so everything that grows with what somebody sends has one.

export const LIMITS = {
  /** Rigs in the file. With the state's own bound this also bounds a view. */
  rigs: 16,
  /** Open view streams, and how long one lasts: the page then comes back through the sign-in, so
   * that somebody who was removed there does not go on looking. */
  viewers: 8,
  viewMs: 10 * 60_000,
  /** Requests of one rig in flight. A publisher needs one, and one more for its goodbye. */
  atOnce: 2,
  /** States one rig may send in one go, and how many per second after that; as many goodbyes,
   * counted apart. A publisher sends at most four a second. */
  burst: 20,
  perSecond: 5,
  /** A request has to be whole within this long, its body too. Node's listener holds to it; the
   * hosted relay has none, so its Durable Object does. */
  requestMs: 10_000,
  /** A rig not heard for this long is offline and its state is dropped. */
  silentMs: 45_000,
  /** A comment line this often keeps a view stream open. */
  commentMs: 15_000,
  /** How often silence, expiry, the allowed list and the rigs file are looked at. */
  tickMs: 1000,
  /** A rig that keeps sending has its "last heard" written at most this often. */
  savedMs: 10_000,
  /** Refusals are counted and logged this often, so that a flood cannot flood the log. */
  logMs: 60_000,
} as const;
