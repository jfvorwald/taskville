/**
 * Moves the wall clock of a process or a page by `shift` ms; performance.now stays as it is. It is
 * also sent to the page as it stands, so it may use nothing from outside itself.
 */
export function shiftClock(shift: number): void {
  const Real = Date;
  const now = () => Real.now() + shift;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget),
    apply: () => new Real(now()).toString(),
    get: (target, key, receiver) => (key === "now" ? now : Reflect.get(target, key, receiver)),
  });
}
