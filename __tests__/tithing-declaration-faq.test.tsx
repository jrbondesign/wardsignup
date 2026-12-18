import { render } from "@testing-library/react";

jest.mock("next/headers", () => ({
  headers: async () => new Map([["host", "wardsignup.com"]]),
}));
jest.mock("@/components/MarketingNav", () => () => null);
jest.mock("@/components/MarketingFooter", () => () => null);

const FREE_FAQ =
  "Yes. Ward Signup is free to use. No credit card required, there is no paid plan, and there are no ads. You can make an online tithing declaration sign up sheet without paying. There is also a printable sheet on this page for members who prefer paper.";

describe("/use-cases/tithing-declaration pricing FAQ", () => {
  it("matches about and FAQ pricing in visible copy and FAQPage JSON-LD", async () => {
    const Page = (await import("@/app/use-cases/tithing-declaration/page")).default;
    const { container } = render(await Page());
    const text = container.textContent ?? "";
    expect(text).toContain(FREE_FAQ);
    expect(text).not.toMatch(/free for up to 10 events/i);

    const ld = Array.from(container.querySelectorAll('script[type="application/ld+json"]')).map((s) =>
      JSON.parse(s.innerHTML),
    );
    const faq = ld.find((j) => j["@type"] === "FAQPage");
    const answer = faq.mainEntity.find(
      (q: { name: string }) => q.name === "Is there a free tithing declaration sign up sheet template?",
    );
    expect(answer.acceptedAnswer.text).toBe(FREE_FAQ);
    expect(JSON.stringify(faq)).not.toMatch(/free for up to 10 events/i);
  });
});
