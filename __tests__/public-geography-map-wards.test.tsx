import { render, screen } from "@testing-library/react";
import PublicGeographyMap from "@/components/PublicGeographyMap";

jest.mock("next/dynamic", () => () => () => null);
jest.mock("leaflet/dist/leaflet.css", () => ({}), { virtual: true });

const city = { city: "Mesa", country: "US", latitude: 33.4, longitude: -111.8, userCount: 3 };

function mockApi(body: Record<string, unknown>) {
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ cities: [city], totalCities: 200, totalUsers: 1007, ...body }),
  })) as unknown as typeof fetch;
}

async function line(): Promise<string> {
  const el = await screen.findByText(/Creators & signups from/);
  return el.textContent!.replace(/\s+/g, " ").trim();
}

describe("PublicGeographyMap count line", () => {
  it("shows wards before cities and people with the same separators", async () => {
    mockApi({ totalWards: 82 });
    render(<PublicGeographyMap />);
    expect(await line()).toBe("Creators & signups from 82 wards · 200 cities · 1007 people");
  });

  it("uses the singular for one ward", async () => {
    mockApi({ totalWards: 1 });
    render(<PublicGeographyMap />);
    expect(await line()).toBe("Creators & signups from 1 ward · 200 cities · 1007 people");
  });

  it("keeps the old line until a ward count exists", async () => {
    mockApi({});
    render(<PublicGeographyMap />);
    expect(await line()).toBe("Creators & signups from 200 cities · 1007 people");
  });

  it("shows only the all time ward count, with no note about wards on the map", async () => {
    mockApi({
      totalWards: 82,
      plottedWards: 57,
      cities: [city, { ...city, city: "Ogden", userCount: 0, wardCount: 1 }],
    });
    const { container } = render(<PublicGeographyMap />);
    expect(await line()).toBe("Creators & signups from 82 wards · 200 cities · 1007 people");
    expect(container.textContent).not.toMatch(/on the map|not plotted|plotted/i);
  });
});
