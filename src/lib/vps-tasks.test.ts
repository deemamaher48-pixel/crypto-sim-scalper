import { describe, expect, it } from "vitest";
import { isVpsTask, VPS_NEEDS_CONFIRM } from "./vps-tasks";

describe("VPS task whitelist", () => {
  it("accepts only whitelisted maintenance tasks", () => {
    expect(isVpsTask("HEALTH")).toBe(true);
    expect(isVpsTask("UPDATE_EA")).toBe(true);
    expect(isVpsTask("powershell rm -r C:/")).toBe(false);
    expect(isVpsTask(undefined)).toBe(false);
  });
  it("allows relay updates only as a confirmed maintenance task", () => {
    expect(isVpsTask("UPDATE_RELAY")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("UPDATE_RELAY")).toBe(true);
  });
  it("requires confirmation for tasks that restart MT5", () => {
    expect(VPS_NEEDS_CONFIRM.has("RESTART_MT5")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("UPDATE_EA")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("HEALTH")).toBe(false);
  });
  it("media setup never restarts MT5 or accepts arbitrary commands", () => {
    expect(isVpsTask("MEDIA_SETUP")).toBe(true);
    expect(VPS_NEEDS_CONFIRM.has("MEDIA_SETUP")).toBe(false);
    expect(isVpsTask("pip install anything")).toBe(false);
  });
});
