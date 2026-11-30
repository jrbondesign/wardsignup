/**
 * Third party $exception noise to drop before it reaches PostHog error tracking.
 *
 * Microsoft Outlook / Defender Safe Links scanners open the links in our emails
 * in a headless browser with a CefSharp bridge. That bridge rejects promises with
 * a plain string such as "Object Not Found Matching Id:1, MethodName:update,
 * ParamCount:4", which posthog-js reports as an UnhandledRejection. No Ward
 * Signup code produces it. Seen from Microsoft (AS8075) IPs only.
 */
const NOISE_PATTERNS: readonly RegExp[] = [/Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/];

type ExceptionLike = {
  event?: string;
  properties?: Record<string, unknown>;
} | null;

/** True when an $exception event is only known third party noise. */
export function isThirdPartyNoiseException(event: ExceptionLike): boolean {
  try {
    if (!event || event.event !== "$exception" || !event.properties) return false;
    const list = event.properties.$exception_list;
    if (!Array.isArray(list) || list.length === 0) return false;
    // Drop only when every exception in the event is noise, so a real error is never lost.
    return list.every((ex) => {
      const value = ex && typeof ex === "object" ? (ex as { value?: unknown }).value : undefined;
      return typeof value === "string" && NOISE_PATTERNS.some((re) => re.test(value));
    });
  } catch {
    return false;
  }
}
