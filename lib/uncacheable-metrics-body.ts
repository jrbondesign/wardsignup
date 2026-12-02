/**
 * Thrown from inside the founder metrics cache function when the body has
 * core.posthogAvailable false. unstable_cache never stores a thrown result, so
 * a failed PostHog read is not reused for the 10 minute cache window. The route
 * catches this and still serves the body, so the page keeps its Supabase
 * metrics and its banner.
 */
export class UncacheableMetricsBody<T = unknown> extends Error {
  constructor(public readonly body: T) {
    super("metrics body not cached: PostHog core counts unavailable");
    this.name = "UncacheableMetricsBody";
  }
}
