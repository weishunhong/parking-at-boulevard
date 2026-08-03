import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDb: vi.fn(),
  registerViaAutomation: vi.fn(),
  scheduleFindOneAndUpdate: vi.fn(),
  scheduleFindOne: vi.fn(),
  scheduleUpdateOne: vi.fn(),
  registrationCreate: vi.fn(),
}));

vi.mock("./db", () => ({ connectDb: mocks.connectDb }));
vi.mock("./register", () => ({
  registerViaAutomation: mocks.registerViaAutomation,
}));
vi.mock("@/models/ScheduleState", () => ({
  ScheduleState: {
    findOneAndUpdate: mocks.scheduleFindOneAndUpdate,
    findOne: mocks.scheduleFindOne,
    updateOne: mocks.scheduleUpdateOne,
  },
}));
vi.mock("@/models/RegistrationEvent", () => ({
  RegistrationEvent: { create: mocks.registrationCreate },
}));

import { runScheduledAutoRegistration } from "./schedule";

describe("runScheduledAutoRegistration in Hobby mode", () => {
  const previousMode = process.env.CRON_SCHEDULE_MODE;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SCHEDULE_MODE = "hobby";

    mocks.connectDb.mockResolvedValue(undefined);
    mocks.registerViaAutomation.mockResolvedValue({
      success: true,
      message: "Registration API HTTP 200 OK",
      durationHours: 7,
    });
    mocks.scheduleFindOneAndUpdate.mockResolvedValue({ processing: true });
    mocks.scheduleUpdateOne.mockResolvedValue({ acknowledged: true });
    mocks.registrationCreate.mockResolvedValue({});

    mocks.scheduleFindOne.mockImplementation(
      ({ laDate }: { laDate: string }) => ({
        lean: async () =>
          laDate === "2026-08-01"
            ? {
                laDate,
                targetMinute: 4,
                targetHourLa: 0,
                autoRunCompletedAt: new Date("2026-08-01T07:04:00.000Z"),
                processing: false,
              }
            : {
                laDate,
                targetMinute: 30,
                targetHourLa: 23,
                autoRunCompletedAt: null,
                processing: false,
              },
      }),
    );
  });

  afterEach(() => {
    if (previousMode === undefined) delete process.env.CRON_SCHEDULE_MODE;
    else process.env.CRON_SCHEDULE_MODE = previousMode;
  });

  it("uses the UTC cron date when the invocation lands before LA midnight", async () => {
    const result = await runScheduledAutoRegistration(
      new Date("2026-08-02T06:30:00.000Z"),
    );

    expect(result).toMatchObject({
      skipped: false,
      laDate: "2026-08-02",
      status: "success",
    });
    expect(mocks.registerViaAutomation).toHaveBeenCalledOnce();
    expect(mocks.registrationCreate).toHaveBeenCalledWith(
      expect.objectContaining({ serviceDate: "2026-08-02" }),
    );
  });

  it("does not reject the daily invocation during standard time", async () => {
    const result = await runScheduledAutoRegistration(
      new Date("2026-12-02T06:30:00.000Z"),
    );

    expect(result).toMatchObject({
      skipped: false,
      laDate: "2026-12-02",
      status: "success",
    });
    expect(mocks.registerViaAutomation).toHaveBeenCalledOnce();
  });
});
