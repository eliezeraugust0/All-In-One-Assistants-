import { describe, expect, it } from "vitest";
import {
  formatOpencodeGoInlineWindow,
  getOpencodeGoUsageQueryKey,
  getWindowLabelI18nKey,
  isOpencodeGoTemplate,
  parseOpencodeGoUsageWindows,
} from "@/utils/opencodeGoUsage";

// Minimal mock i18n — maps keys to their en.json values
const t = (key: string, options?: Record<string, string>): string => {
  const en: Record<string, string> = {
    "usage.opencodeGoInlineFormat":
      "{{label}} remaining {{remaining}}{{unit}}{{resetIn}}",
    "usage.windowLabelWeekly": "Weekly",
    "usage.windowLabelMonthly": "Monthly",
  };
  let result = en[key] ?? key;
  if (options) {
    for (const [k, v] of Object.entries(options)) {
      result = result.replace(`{{${k}}}`, v);
    }
  }
  return result;
};

describe("parseOpencodeGoUsageWindows", () => {
  it("parses OpenCode GO window details from UsageData.extra", () => {
    const windows = parseOpencodeGoUsageWindows({
      planName: "OpenCode GO",
      extra: JSON.stringify({
        opencodeGoWindows: [
          {
            label: "5h",
            used: 10,
            remaining: 90,
            total: 100,
            unit: "%",
            resetIn: "▼1m",
          },
          {
            label: "Weekly",
            used: 20,
            remaining: 80,
            total: 100,
            unit: "%",
            resetIn: "▼3m",
          },
        ],
      }),
    });

    expect(windows).toEqual([
      {
        label: "5h",
        used: 10,
        remaining: 90,
        total: 100,
        unit: "%",
        resetIn: "▼1m",
      },
      {
        label: "Weekly",
        used: 20,
        remaining: 80,
        total: 100,
        unit: "%",
        resetIn: "▼3m",
      },
    ]);
  });

  it("returns an empty list for non OpenCode GO extra values", () => {
    expect(
      parseOpencodeGoUsageWindows({
        planName: "Balance",
        extra: "plain text",
      }),
    ).toEqual([]);
  });

  it("returns empty for empty extra string", () => {
    expect(parseOpencodeGoUsageWindows({ extra: "" })).toEqual([]);
  });

  it("returns empty when extra is not valid JSON", () => {
    expect(
      parseOpencodeGoUsageWindows({ extra: "{invalid json" }),
    ).toEqual([]);
  });

  it("returns empty when opencodeGoWindows key is missing", () => {
    expect(
      parseOpencodeGoUsageWindows({
        extra: JSON.stringify({ otherKey: [] }),
      }),
    ).toEqual([]);
  });

  it("returns empty when opencodeGoWindows is not an array", () => {
    expect(
      parseOpencodeGoUsageWindows({
        extra: JSON.stringify({ opencodeGoWindows: "not-array" }),
      }),
    ).toEqual([]);
  });

  it("skips entries missing required fields", () => {
    const windows = parseOpencodeGoUsageWindows({
      extra: JSON.stringify({
        opencodeGoWindows: [
          { label: "valid", used: 50, remaining: 50, total: 100, unit: "%" },
          { label: "incomplete" }, // missing used, remaining, …
          null,
          42,
          "not-an-object",
        ],
      }),
    });
    expect(windows).toHaveLength(1);
    expect(windows[0].label).toBe("valid");
  });

  it("skips entries with NaN or Infinity numbers", () => {
    expect(
      parseOpencodeGoUsageWindows({
        extra: JSON.stringify({
          opencodeGoWindows: [
            {
              label: "bad",
              used: NaN,
              remaining: Infinity,
              total: 100,
              unit: "%",
            },
          ],
        }),
      }),
    ).toEqual([]);
  });
});

describe("getOpencodeGoUsageQueryKey", () => {
  it("builds a stable non-secret query key from workspace and cookie fingerprint", () => {
    expect(
      getOpencodeGoUsageQueryKey("provider-1", "opencode", {
        workspaceId: "ws_123",
        authCookie: "auth=secret-token; other=value",
      }),
    ).toEqual([
      "usage",
      "provider-1",
      "opencode",
      "opencode_go",
      "ws_123",
      "len30:hash2286306335",
    ]);
  });

  it("uses 'empty' fingerprint when authCookie is falsy", () => {
    expect(
      getOpencodeGoUsageQueryKey("provider-1", "opencode", {
        workspaceId: "ws_123",
        authCookie: "",
      }),
    ).toEqual([
      "usage",
      "provider-1",
      "opencode",
      "opencode_go",
      "ws_123",
      "empty",
    ]);
  });

  it("uses default empty values when credentials are omitted", () => {
    expect(getOpencodeGoUsageQueryKey("provider-1", "opencode")).toEqual([
      "usage",
      "provider-1",
      "opencode",
      "opencode_go",
      "",
      "empty",
    ]);
  });
});

describe("formatOpencodeGoInlineWindow", () => {
  it("formats inline badges with remaining quota and reset time", () => {
    expect(
      formatOpencodeGoInlineWindow(t, {
        label: "5h",
        used: 11,
        remaining: 89,
        total: 100,
        unit: "%",
        resetIn: "▼35m",
      }),
    ).toBe("5h remaining 89%[35m]");

    expect(
      formatOpencodeGoInlineWindow(t, {
        label: "Weekly",
        used: 4,
        remaining: 96,
        total: 100,
        unit: "%",
        resetIn: "▼6d1h",
      }),
    ).toBe("Weekly remaining 96%[6d1h]");

    expect(
      formatOpencodeGoInlineWindow(t, {
        label: "Monthly",
        used: 2,
        remaining: 98,
        total: 100,
        unit: "%",
        resetIn: "▼29d18h",
      }),
    ).toBe("Monthly remaining 98%[29d18h]");
  });

  it("omits resetIn bracket when resetIn is undefined", () => {
    expect(
      formatOpencodeGoInlineWindow(t, {
        label: "5h",
        used: 50,
        remaining: 50,
        total: 100,
        unit: "%",
      }),
    ).toBe("5h remaining 50%");
  });
});

describe("getWindowLabelI18nKey", () => {
  it("maps window labels to i18n keys", () => {
    expect(getWindowLabelI18nKey("Weekly")).toBe("usage.windowLabelWeekly");
    expect(getWindowLabelI18nKey("Monthly")).toBe("usage.windowLabelMonthly");
  });

  it("passes through unrecognized labels unchanged", () => {
    expect(getWindowLabelI18nKey("5h")).toBe("5h");
    expect(getWindowLabelI18nKey("Daily")).toBe("Daily");
  });
});

describe("isOpencodeGoTemplate", () => {
  it("detects opencode_go template type", () => {
    expect(isOpencodeGoTemplate("opencode_go")).toBe(true);
    expect(isOpencodeGoTemplate("custom")).toBe(false);
    expect(isOpencodeGoTemplate(undefined)).toBe(false);
  });
});
