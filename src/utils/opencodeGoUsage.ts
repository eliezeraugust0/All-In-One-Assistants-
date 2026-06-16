import type { UsageData } from "@/types";
import type { AppId } from "@/lib/api";

export interface OpencodeGoUsageWindow {
  label: string;
  used: number;
  remaining: number;
  total: number;
  unit: string;
  resetIn?: string;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function parseOpencodeGoUsageWindows(
  data: UsageData,
): OpencodeGoUsageWindow[] {
  if (!data.extra?.trimStart().startsWith("{")) return [];

  try {
    const parsed = JSON.parse(data.extra) as {
      opencodeGoWindows?: unknown;
    };
    if (!Array.isArray(parsed.opencodeGoWindows)) return [];

    return parsed.opencodeGoWindows.flatMap((window) => {
      if (
        !window ||
        typeof window !== "object" ||
        !("label" in window) ||
        !("used" in window) ||
        !("remaining" in window) ||
        !("total" in window) ||
        !("unit" in window)
      ) {
        return [];
      }

      const candidate = window as Record<string, unknown>;
      if (
        typeof candidate.label !== "string" ||
        !isNumber(candidate.used) ||
        !isNumber(candidate.remaining) ||
        !isNumber(candidate.total) ||
        typeof candidate.unit !== "string"
      ) {
        return [];
      }

      return [
        {
          label: candidate.label,
          used: candidate.used,
          remaining: candidate.remaining,
          total: candidate.total,
          unit: candidate.unit,
          resetIn:
            typeof candidate.resetIn === "string"
              ? candidate.resetIn
              : undefined,
        },
      ];
    });
  } catch {
    return [];
  }
}

export function getOpencodeGoAuthCookieFingerprint(authCookie: string): string {
  if (!authCookie) return "empty";
  // djb2 hash — fast, deterministic, collision-resistant enough for cache keys
  let hash = 5381;
  for (let i = 0; i < authCookie.length; i++) {
    hash = ((hash << 5) + hash + authCookie.charCodeAt(i)) >>> 0;
  }
  return `len${authCookie.length}:hash${hash}`;
}

export function getOpencodeGoUsageQueryKey(
  providerId: string,
  appId: AppId,
  credentials: {
    workspaceId?: string;
    authCookie?: string;
  } = {},
) {
  return [
    "usage",
    providerId,
    appId,
    "opencode_go",
    credentials.workspaceId || "",
    getOpencodeGoAuthCookieFingerprint(credentials.authCookie || ""),
  ] as const;
}

export function isOpencodeGoTemplate(templateType?: string): boolean {
  return templateType === "opencode_go";
}

/** Map backend window label → i18n key for the locale-aware display label. */
export function getWindowLabelI18nKey(label: string): string {
  if (label === "Weekly") return "usage.windowLabelWeekly";
  if (label === "Monthly") return "usage.windowLabelMonthly";
  return label; // "5h" or unknown — pass through unchanged
}

function formatResetIn(resetIn?: string): string {
  return resetIn?.replace(/^▼/, "") ?? "";
}

/** Format an OpenCode Go window for inline badge display.
 *  @param t — i18n translation function
 *  @param window — parsed usage window
 *  @param formatKey — i18n key for the format template (e.g., "usage.opencodeGoInlineFormat")
 *  @param labelT — i18n translation function for the label (may be different from t in some contexts)
 */
export function formatOpencodeGoInlineWindow(
  t: (key: string, options?: Record<string, string>) => string,
  window: OpencodeGoUsageWindow,
  formatKey = "usage.opencodeGoInlineFormat",
): string {
  const labelKey = getWindowLabelI18nKey(window.label);
  const label = labelKey !== window.label ? t(labelKey) : window.label;
  const remaining = window.remaining.toFixed(0);
  const resetIn = formatResetIn(window.resetIn);
  return t(formatKey, {
    label,
    remaining,
    unit: window.unit,
    resetIn: resetIn ? `[${resetIn}]` : "",
  });
}
