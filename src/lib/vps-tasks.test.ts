import { describe, expect, it } from "vitest";
import { isVpsTask, VPS_NEEDS_CONFIRM } from "./vps-tasks";

describe("VPS task whitelist", () => {
  it("accepts only the four maintenance tasks", () => {
    expect(isVpsTask("HEALTH")).toBe(true);
    expect(isVpsTask("UPDATE_EA")).toBe(true);
    expect(isVpsTask("powershell rm -r C:/")).toBe(false);
    expect(isVpsTask(undefined)).toBe(false);
  });
  it("requires confirmation for tasks that restart MT5", () => {
    expect(VPS_NEEDS_CONFIRM.has("RESTART_MT5")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("UPDATE_EA")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("HEALTH")).toBe(false);
  });
});
