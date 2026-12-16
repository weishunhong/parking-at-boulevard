import type { ParkingFormEnv } from "./parking-env";

/** Placeholders for PARKING_POST_BODY_JSON: {{SMART_DECAL}}, {{VEHICLE}}, {{VIEWPOINT}}, … */
export function parkingPostPlaceholders(
  form: ParkingFormEnv,
  at: Date = new Date(),
): Record<string, string> {
  return {
    SMART_DECAL: form.smartDecalNumber ?? "",
    VEHICLE: form.vehiclePlate ?? "",
    HOME: form.home ?? "",
    LOCATION: form.locationId ?? "",
    LIFETIME: form.lifetimeIso,
    POLICY: form.policyId,
    MEDIA_QUERY: form.mediaQueryId,
    TENANT: form.tenantSlug,
    EMAIL: form.email ?? "",
    CONTACT_NAME: form.contactName ?? "",
    VIEWPOINT: at.toISOString(),
  };
}

export function substitutePlaceholders(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    return vars[key] ?? "";
  });
}

/**
 * When `PARKING_POST_URL` is copied from the browser, the query string often
 * still contains `duration=PT1H` (or similar). We override `duration` from env
 * and set `viewpoint` to the **request instant** (same as when the cron/manual
 * run executes) so PT5H starts from that moment.
 */
export function resolveParkingPostUrl(
  form: ParkingFormEnv,
  at: Date = new Date(),
): string | null {
  const full = process.env.PARKING_POST_URL?.trim();
  if (full) {
    try {
      const u = new URL(full);
      u.searchParams.set("duration", form.lifetimeIso);
      u.searchParams.set("viewpoint", at.toISOString());
      return u.toString();
    } catch {
      return full;
    }
  }
  const rel = process.env.PARKING_POST_RELATIVE_PATH?.trim();
  if (!rel) return null;
  const path = rel.replace(/^\/+/, "");
  return `${form.apiBaseUrl}/${form.tenantSlug}/${path}`;
}

function stripEmpty(
  o: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...o };
  for (const k of Object.keys(out)) {
    if (out[k] === undefined || out[k] === "") {
      delete out[k];
    }
  }
  return out;
}

/** Default JSON body (names aligned with page forms + query). Adjust via PARKING_POST_BODY_JSON. */
export function buildDefaultPostPayload(
  form: ParkingFormEnv,
): Record<string, unknown> {
  return stripEmpty({
    policy: form.policyId,
    mediaQuery: form.mediaQueryId,
    smartDecal: form.smartDecalNumber,
    media: form.smartDecalNumber,
    vehicle: form.vehiclePlate,
    location: form.locationId,
    lifetime: form.lifetimeIso,
    home: form.home,
    email: form.email,
    contactName: form.contactName,
  });
}

export function buildPostJsonBody(
  form: ParkingFormEnv,
  at: Date = new Date(),
): string {
  const raw = process.env.PARKING_POST_BODY_JSON?.trim();
  const vars = parkingPostPlaceholders(form, at);
  if (raw) {
    const filled = substitutePlaceholders(raw, vars);
    try {
      JSON.parse(filled);
    } catch {
      throw new Error(
        "PARKING_POST_BODY_JSON is not valid JSON after placeholder substitution",
      );
    }
    return filled;
  }
  return JSON.stringify(buildDefaultPostPayload(form));
}

export async function postParkingRegistration(
  postUrl: string,
  form: ParkingFormEnv,
  at: Date = new Date(),
): Promise<{ ok: boolean; status: number; bodyText: string }> {
  const url = new URL(postUrl);
  const apiBase = new URL(form.apiBaseUrl);
  if (
    url.origin !== apiBase.origin || url.protocol !== "https:" ||
    url.username || url.password || apiBase.username || apiBase.password
  ) {
    throw new Error("Parking registration must use the configured HTTPS API origin");
  }
  const location = url.searchParams.get("location") || form.tenantSlug;
  const policy = url.searchParams.get("policy") || form.policyId;
  const unit = form.home;
  const passcode = form.passcode;
  if (!unit || !passcode) {
    throw new Error("Permit token exchange requires PARKING_HOME and PARKING_PASSCODE");
  }

  const fields: unknown = JSON.parse(buildPostJsonBody(form, at));
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    throw new Error("Parking registration fields must be a JSON object");
  }
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (isPermitCredentialField(key) || value == null || value === "") continue;
    if (!["string", "number", "boolean"].includes(typeof value)) {
      throw new Error("Parking registration fields must contain scalar values");
    }
    body.set(key, String(value));
  }
  // The captured URL can contain a raw passcode. Only copy permit form fields.
  const submitUrl = new URL(apiBase.origin);
  submitUrl.pathname = url.pathname;
  for (const key of ["media", "vehicle", "space", "email", "tel", "name", "notes", "reason"]) {
    const value = url.searchParams.get(key);
    if (value) body.set(key, value);
  }
  body.delete("issue");
  body.set("location", location);
  body.set("policy", policy);
  body.set("duration", form.lifetimeIso);

  for (const key of ["location", "policy", "media", "vehicle", "space", "duration"]) {
    const value = body.get(key);
    if (typeof value === "string") submitUrl.searchParams.set(key, value);
  }
  submitUrl.searchParams.set("viewpoint", at.toISOString());
  submitUrl.searchParams.set("issue", "true");
  submitUrl.searchParams.set("operation", "issue");
  submitUrl.searchParams.set("auth_method", "resident");

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "parking-at-boulevard/1.0",
  };
  const tokenUrl = new URL("/v1/accounts/auth/tokens", apiBase.origin);
  tokenUrl.search = new URLSearchParams({
    location,
    policy,
    tenant: unit,
    viewpoint: at.toISOString(),
    operation: "exchange",
    for: "issue",
    auth_method: "resident",
    "log.client": "parkingattendant-v1",
    "log.limit": "permits",
  }).toString();
  const exchange = await fetch(tokenUrl, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers,
    body: new URLSearchParams({
      location,
      tenant: unit,
      password: passcode,
      limit: "permits",
      context: policy,
    }),
  });
  if (!exchange.ok) {
    throw new Error(`Permit token exchange HTTP ${exchange.status}`);
  }
  const authorization: { token?: unknown } | null = await exchange.json().catch(() => null);
  const token = authorization?.token;
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Permit token exchange returned no token");
  }
  body.set("tenant", token);

  const res = await fetch(submitUrl, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers,
    body,
  });

  const bodyText = (await res.text())
    .replaceAll(token, "[redacted]")
    .replaceAll(passcode, "[redacted]");
  return { ok: res.ok, status: res.status, bodyText };
}

function isPermitCredentialField(key: string): boolean {
  return /token|password|passcode|authorization|authentication/i.test(key) ||
    /^(?:tenant|home|account|cookie|payment)(?:[._-]|$)/i.test(key);
}
