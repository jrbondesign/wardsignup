import { describe, it, expect } from "@jest/globals";
import { isThirdPartyNoiseException } from "@/lib/posthog-exception-noise";

const ex = (...values: string[]) => ({
  event: "$exception",
  properties: { $exception_list: values.map((value) => ({ type: "UnhandledRejection", value })) },
});

const SAFE_LINKS =
  "Non-Error promise rejection captured with value: Object Not Found Matching Id:1, MethodName:update, ParamCount:4";

describe("third party exception noise", () => {
  it("matches the Safe Links scanner rejection for any id, method and count", () => {
    expect(isThirdPartyNoiseException(ex(SAFE_LINKS))).toBe(true);
    expect(isThirdPartyNoiseException(ex("Object Not Found Matching Id:37, MethodName:click, ParamCount:0"))).toBe(true);
  });

  it("keeps real exceptions", () => {
    expect(isThirdPartyNoiseException(ex("TypeError: Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isThirdPartyNoiseException(ex("Object Not Found"))).toBe(false);
    expect(isThirdPartyNoiseException(ex(SAFE_LINKS, "TypeError: boom"))).toBe(false);
  });

  it("ignores other events and odd shapes", () => {
    expect(isThirdPartyNoiseException({ event: "$pageview", properties: { $exception_list: [{ value: SAFE_LINKS }] } })).toBe(false);
    expect(isThirdPartyNoiseException({ event: "$exception", properties: {} })).toBe(false);
    expect(isThirdPartyNoiseException({ event: "$exception", properties: { $exception_list: [] } })).toBe(false);
    expect(isThirdPartyNoiseException({ event: "$exception", properties: { $exception_list: [null, 3] } })).toBe(false);
    expect(isThirdPartyNoiseException(null)).toBe(false);
  });
});
