/**
 * Homepage hydration: the marketing footer copyright year must match on the
 * server and in the browser. new Date().getFullYear() follows the local zone,
 * so a UTC server and an Arizona visitor disagreed after 5 PM Phoenix on
 * New Year's Eve.
 */
import { renderToString } from "react-dom/server";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { BrandProvider } from "@/components/BrandProvider";
import MarketingFooter from "@/components/MarketingFooter";
import { getDefaultPublicBrand } from "@/lib/brand";

function ui() {
  return (
    <BrandProvider brand={getDefaultPublicBrand()}>
      <MarketingFooter />
    </BrandProvider>
  );
}

describe("MarketingFooter copyright year", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("prints the Phoenix year on New Year's Eve evening, when UTC is already next year", () => {
    // Same instant as the Dec 31 2026 homepage hydration error: 6:12 PM Phoenix.
    jest.setSystemTime(new Date("2027-01-01T01:12:17.215Z"));

    const html = renderToString(ui());
    expect(html).toContain("2026");
    expect(html).not.toContain("2027");
    expect(html).toContain("All rights reserved.");

    render(ui());
    expect(screen.getByText("© 2026 Ward Signup. All rights reserved.")).toBeInTheDocument();
  });

  it("rolls to the new year at Phoenix midnight, not UTC midnight", () => {
    jest.setSystemTime(new Date("2027-01-01T07:00:00.000Z"));

    const html = renderToString(ui());
    expect(html).toContain("©");
    expect(html).toContain("2027");
    expect(html).not.toContain("2026");

    render(ui());
    expect(screen.getByText("© 2027 Ward Signup. All rights reserved.")).toBeInTheDocument();
  });

  it("does not read the local calendar year during render", () => {
    const footer = require("fs").readFileSync(
      require("path").join(__dirname, "../components/MarketingFooter.tsx"),
      "utf8",
    );
    const home = require("fs").readFileSync(
      require("path").join(__dirname, "../components/HomePage.tsx"),
      "utf8",
    );
    expect(footer).toContain("phoenixYear()");
    expect(footer).not.toContain("getFullYear()");
    expect(home).not.toContain("getFullYear()");
  });
});
