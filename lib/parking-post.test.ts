import { describe, expect, it, vi, afterEach } from "vitest";
import { postParkingRegistration, resolveParkingPostUrl, substitutePlaceholders } from "./parking-post";
import type { ParkingFormEnv } from "./parking-env";

const minimalForm = (lifetimeIso: string): ParkingFormEnv => ({
  baseUrl: "https://boulevard.parkingattendant.com",
  tenantSlug: "t",
  policyId: "p",
  mediaQueryId: "m",
  apiBaseUrl: "https://api.propertyboss.io",
  smartDecalNumber: "1",
  vehiclePlate: "ABC",
  passcode: "x",
  locationId: "loc",
  home: "h",
  email: "a@b.c",
  contactName: undefined,
  cookie: undefined,
  lifetimeIso,
});

describe("resident permit registration", () => {
  const at = new Date("2026-12-16T08:03:00.000Z");
  const form = { ...minimalForm("PT7H"), passcode: "test-passcode" };
  const url = "https://api.propertyboss.io/v1/permits/temporary?location=t&policy=p&token=old-passcode&tel=5550123";

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("exchanges the passcode before submitting a permit with the fresh token", async () => {
    vi.stubEnv("PARKING_POST_BODY_JSON", '{"media":"1","vehicle":"ABC","passcode":"test-passcode","token":"old-passcode"}');
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "permit-token" }))
      .mockResolvedValueOnce(Response.json({ item: { id: "permit-id" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(postParkingRegistration(url, form, at)).resolves.toMatchObject({ ok: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [authUrl, auth] = fetchMock.mock.calls[0];
    expect(new URL(String(authUrl)).pathname).toBe("/v1/accounts/auth/tokens");
    expect(new URL(String(authUrl)).searchParams.get("operation")).toBe("exchange");
    expect(auth?.method).toBe("POST");
    expect(Object.fromEntries(auth?.body as URLSearchParams)).toEqual({
      location: "t", tenant: "h", password: "test-passcode", limit: "permits", context: "p",
    });

    const [permitUrl, permit] = fetchMock.mock.calls[1];
    const target = new URL(String(permitUrl));
    expect(target.pathname).toBe("/v1/permits/temporary");
    expect(target.searchParams.get("duration")).toBe("PT7H");
    expect(target.searchParams.get("viewpoint")).toBe(at.toISOString());
    expect(target.searchParams.get("issue")).toBe("true");
    expect(target.searchParams.has("token")).toBe(false);
    expect(target.searchParams.has("tenant")).toBe(false);
    expect(permit?.method).toBe("POST");
    expect(Object.fromEntries(permit?.body as FormData)).toMatchObject({
      tenant: "permit-token", vehicle: "ABC", duration: "PT7H", tel: "5550123",
    });
    expect((permit?.body as FormData).has("passcode")).toBe(false);
    expect((permit?.body as FormData).has("token")).toBe(false);
  });

  it.each([
    [() => Response.json({ message: "test-passcode" }, { status: 401 }), "Permit token exchange HTTP 401"],
    [() => Response.json({}), "Permit token exchange returned no token"],
  ] as const)("stops before registering when the exchange fails", async (response, message) => {
    vi.stubEnv("PARKING_POST_BODY_JSON", undefined);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(response());
    vi.stubGlobal("fetch", fetchMock);
    await expect(postParkingRegistration(url, form, at)).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("substitutePlaceholders", () => {
  it("replaces known keys", () => {
    expect(
      substitutePlaceholders('{"v":"{{VEHICLE}}","p":"{{PASSCODE}}"}', {
        VEHICLE: "ABC123",
        PASSCODE: "secret",
      }),
    ).toBe('{"v":"ABC123","p":"secret"}');
  });
});

describe("resolveParkingPostUrl", () => {
  const prevUrl = process.env.PARKING_POST_URL;
  const prevRel = process.env.PARKING_POST_RELATIVE_PATH;

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.PARKING_POST_URL;
    else process.env.PARKING_POST_URL = prevUrl;
    if (prevRel === undefined) delete process.env.PARKING_POST_RELATIVE_PATH;
    else process.env.PARKING_POST_RELATIVE_PATH = prevRel;
    vi.useRealTimers();
  });

  it("overrides duration and viewpoint on full PARKING_POST_URL", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-02T19:00:00.000Z"));
    process.env.PARKING_POST_URL =
      "https://api.propertyboss.io/v1/permits/temporary?viewpoint=OLD&duration=PT1H&vehicle=X";
    delete process.env.PARKING_POST_RELATIVE_PATH;

    const u = resolveParkingPostUrl(minimalForm("PT5H"));
    expect(u).toBeTruthy();
    const parsed = new URL(u!);
    expect(parsed.searchParams.get("duration")).toBe("PT5H");
    expect(parsed.searchParams.get("viewpoint")).toBe("2026-04-02T19:00:00.000Z");
    expect(parsed.searchParams.get("vehicle")).toBe("X");
  });

  it("leaves URL unchanged when parse fails", () => {
    process.env.PARKING_POST_URL = "not-a-url";
    expect(resolveParkingPostUrl(minimalForm("PT5H"))).toBe("not-a-url");
  });
});
