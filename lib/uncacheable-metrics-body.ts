/**
 * Thrown from inside the founder metrics cache function when the body has
 * core.posthogAvailable false. unstable_cache never stores a thrown result, so
 * a failed PostHog read is not reused for the 10 minute cache window. The route
 * catches this and still serves the body, so the page keeps its Supabase
 * metrics and its banner.
 *
 * `body` is non-enumerable so a log of this error (Next logs it if a stale
 * revalidation throws) does not print the admin payload.
 */
export class UncacheableMetricsBody<T = unknown> extends Error {
  readonly body!: T;
  constructor(body: T) {
    super("metrics body not cached: PostHog core counts unavailable");
    this.name = "UncacheableMetricsBody";
    Object.defineProperty(this, "body", { value: body, enumerable: false, writable: false });
  }
}
