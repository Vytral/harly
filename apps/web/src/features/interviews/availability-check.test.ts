import { describe, expect, it, vi } from "vitest";

import {
  availabilityQuery,
  createAvailabilityChecker,
  type AvailabilityQuery,
  type AvailabilityState,
} from "./availability-check";

type Result = { busy: number; error?: string };

const input = {
  date: "2030-06-01",
  time: "10:00",
  durationMins: 45,
  interviewerId: "lead",
  panelIds: ["p1", ""],
  candidateId: "candidate-1",
  excludeInterviewId: "interview-1",
};
const query = (time = "10:00") => availabilityQuery({ ...input, time })!;

function deferred() {
  let resolve!: (value: Result) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Result>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(check: (opts: unknown) => Promise<Result>) {
  const states: AvailabilityState<Result>[] = [];
  const run = createAvailabilityChecker<Result>({
    check,
    timeZone: () => "UTC",
    onState: (state) => states.push(state),
  });
  return { run, states, last: () => states.at(-1) };
}

describe("availabilityQuery", () => {
  it("asks about the candidate, the lead and the panel, leaving out the edited interview", () => {
    expect(availabilityQuery(input)).toEqual({
      date: "2030-06-01",
      time: "10:00",
      durationMins: 45,
      interviewerIds: ["lead", "p1"],
      candidateId: "candidate-1",
      excludeInterviewId: "interview-1",
    } satisfies AvailabilityQuery);
  });

  it("changes when a panel interviewer is added or removed", () => {
    expect(availabilityQuery({ ...input, panelIds: ["p1", "p2"] })).not.toEqual(availabilityQuery(input));
    expect(availabilityQuery({ ...input, panelIds: [] })).not.toEqual(availabilityQuery(input));
  });

  it("is null without a date and a time", () => {
    expect(availabilityQuery({ ...input, date: "" })).toBeNull();
    expect(availabilityQuery({ ...input, time: "" })).toBeNull();
  });
});

describe("createAvailabilityChecker", () => {
  it("sends the window and the people to the server", async () => {
    const check = vi.fn(async () => ({ busy: 0 }));
    const { run } = setup(check);
    await run(query());
    expect(check).toHaveBeenCalledWith({
      timeMin: new Date("2030-06-01T10:00:00.000Z"),
      timeMax: new Date("2030-06-01T10:45:00.000Z"),
      interviewerIds: ["lead", "p1"],
      candidateId: "candidate-1",
      excludeInterviewId: "interview-1",
    });
  });

  it("keeps the newest answer when an older one arrives late", async () => {
    const slow = deferred();
    const fast = deferred();
    const check = vi.fn().mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const { run, last } = setup(check);
    const first = run(query("10:00"));
    const second = run(query("11:00"));
    fast.resolve({ busy: 0 });
    await second;
    slow.resolve({ busy: 3 });
    await first;
    expect(last()).toEqual({ status: "checked", result: { busy: 0 } });
  });

  it("drops an answer in flight when the fields are cleared", async () => {
    const pending = deferred();
    const { run, last } = setup(() => pending.promise);
    const first = run(query());
    await run(null);
    pending.resolve({ busy: 3 });
    await first;
    expect(last()).toEqual({ status: "idle" });
  });

  it("says when the check failed instead of reading as free", async () => {
    const thrown = setup(async () => {
      throw new Error("offline");
    });
    await thrown.run(query());
    expect(thrown.last()).toEqual({ status: "unavailable" });

    const refused = setup(async () => ({ busy: 0, error: "Could not check." }));
    await refused.run(query());
    expect(refused.last()).toEqual({ status: "unavailable" });
  });
});
