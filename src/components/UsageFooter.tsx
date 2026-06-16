import React from "react";
import { RefreshCw, AlertCircle, Clock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { type AppId } from "@/lib/api";
import { useUsageQuery } from "@/lib/query/queries";
import { UsageData, Provider } from "@/types";
import { usageApi } from "@/lib/api/usage";
import { TierBadge } from "@/components/SubscriptionQuotaFooter";
import type { QuotaTier } from "@/types/subscription";
import {
  getOpencodeGoUsageQueryKey,
  getWindowLabelI18nKey,
  isOpencodeGoTemplate,
  parseOpencodeGoUsageWindows,
  type OpencodeGoUsageWindow,
} from "@/utils/opencodeGoUsage";

// Progress bar color thresholds for usage percentage
const USAGE_WARNING_THRESHOLD = 70;
const USAGE_CRITICAL_THRESHOLD = 90;

interface UsageFooterProps {
  provider: Provider;
  providerId: string;
  appId: AppId;
  usageEnabled: boolean; // 是否启用了用量查询
  isCurrent: boolean; // 是否为当前激活的供应商
  isInConfig?: boolean; // OpenCode: 是否已添加到配置
  inline?: boolean; // 是否内联显示（在按钮左侧）
}

/** UsageData → QuotaTier 转换（Token Plan 使用） */
function toQuotaTier(data: UsageData): QuotaTier {
  const extra = data.extra;
  if (extra && extra.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(extra);
      return {
        name: data.planName || "",
        utilization: data.used || 0,
        resetsAt: parsed.resetsAt || null,
        usedValueUsd: parsed.usedValueUsd ?? null,
        maxValueUsd: parsed.maxValueUsd ?? null,
        planLabel: parsed.planLabel ?? null,
      };
    } catch {
      // fall through to plain string
    }
  }
  return {
    name: data.planName || "",
    utilization: data.used || 0,
    resetsAt: extra || null,
  };
}

const UsageFooter: React.FC<UsageFooterProps> = ({
  provider,
  providerId,
  appId,
  usageEnabled,
  isCurrent,
  isInConfig = false,
  inline = false,
}) => {
  const { t } = useTranslation();
  const isTokenPlan =
    provider.meta?.usage_script?.templateType === "token_plan";
  const isOpencodeGo = isOpencodeGoTemplate(
    provider.meta?.usage_script?.templateType,
  );
  const opencodeGoWorkspaceId =
    provider.meta?.usage_script?.opencodeGoWorkspaceId ?? "";
  const opencodeGoAuthCookie =
    provider.meta?.usage_script?.opencodeGoAuthCookie ?? "";

  // 统一的用量查询（自动查询仅对当前激活的供应商启用）
  // OpenCode（累加模式）：使用 isInConfig 代替 isCurrent
  const shouldAutoQuery = appId === "opencode" ? isInConfig : isCurrent;
  const autoQueryInterval = shouldAutoQuery
    ? provider.meta?.usage_script?.autoQueryInterval || 0
    : 0;

  // ── OpenCode Go 套餐：独立查询路径（不使用 queryProviderUsage 路由） ──
  const opencodeGoQuery = useQuery({
    queryKey: getOpencodeGoUsageQueryKey(providerId, appId, {
      workspaceId: opencodeGoWorkspaceId,
      authCookie: opencodeGoAuthCookie,
    }),
    queryFn: async () => {
      if (!opencodeGoWorkspaceId || !opencodeGoAuthCookie) {
        throw new Error("OpenCode Go credentials not configured");
      }
      return usageApi.getOpencodeGoQuota(
        opencodeGoWorkspaceId,
        opencodeGoAuthCookie,
      );
    },
    enabled:
      usageEnabled &&
      isOpencodeGo &&
      !!opencodeGoWorkspaceId &&
      !!opencodeGoAuthCookie,
    refetchInterval:
      isOpencodeGo && shouldAutoQuery && autoQueryInterval > 0
        ? Math.max(autoQueryInterval, 1) * 60 * 1000
        : false,
    refetchIntervalInBackground: true,
    staleTime:
      autoQueryInterval > 0 ? autoQueryInterval * 60 * 1000 : 5 * 60 * 1000,
    retry: 1,
    retryDelay: 1500,
  });

  // ── 普通用量查询 ──
  const usageQuery = useUsageQuery(providerId, appId, {
    enabled: usageEnabled && !isOpencodeGo,
    autoQueryInterval: isOpencodeGo ? 0 : autoQueryInterval,
  });

  // ── 选择数据源 ──
  const queryToUse = isOpencodeGo ? opencodeGoQuery : usageQuery;
  const { data: usage, isFetching: loading, refetch } = queryToUse;
  const lastQueriedAt = isOpencodeGo
    ? opencodeGoQuery.dataUpdatedAt > 0
      ? opencodeGoQuery.dataUpdatedAt
      : null
    : usageQuery.lastQueriedAt;

  // 🆕 定期更新当前时间，用于刷新相对时间显示
  const [now, setNow] = React.useState(Date.now());

  React.useEffect(() => {
    if (!lastQueriedAt) return;

    // 每30秒更新一次当前时间，触发相对时间显示的刷新
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 30000); // 30秒

    return () => clearInterval(interval);
  }, [lastQueriedAt]);

  // 只在启用用量查询且有数据时显示
  if (!usageEnabled || !usage) return null;

  // 错误状态
  if (!usage.success) {
    if (inline) {
      return (
        <div className="inline-flex items-center gap-2 text-xs rounded-lg border border-border-default bg-card px-3 py-2 shadow-sm">
          <div className="flex items-center gap-1.5 text-red-500 dark:text-red-400">
            <AlertCircle size={12} />
            <span>{t("usage.queryFailed")}</span>
          </div>
          <button
            onClick={() => refetch()}
            disabled={loading}
            className="p-1 rounded hover:bg-muted transition-colors disabled:opacity-50 flex-shrink-0"
            title={t("usage.refreshUsage")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      );
    }

    return (
      <div className="mt-3 rounded-xl border border-border-default bg-card px-4 py-3 shadow-sm">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-red-500 dark:text-red-400">
            <AlertCircle size={14} />
            <span>{usage.error || t("usage.queryFailed")}</span>
          </div>

          {/* 刷新按钮 */}
          <button
            onClick={() => refetch()}
            disabled={loading}
            className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50 flex-shrink-0"
            title={t("usage.refreshUsage")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>
    );
  }

  const usageDataList = usage.data || [];

  // 无数据时不显示
  if (usageDataList.length === 0) return null;
  const opencodeGoWindows = isOpencodeGo
    ? parseOpencodeGoUsageWindows(usageDataList[0])
    : [];

  // ── Token Plan：订阅风格内联渲染（百分比徽章 + 倒计时） ──
  if (isTokenPlan && inline) {
    return (
      <div className="flex flex-col items-end gap-1 text-xs whitespace-nowrap flex-shrink-0">
        {/* 第一行：查询时间 + 刷新 */}
        <div className="flex items-center gap-2 justify-end">
          <span className="text-[10px] text-muted-foreground/70 flex items-center gap-1">
            <Clock size={10} />
            {lastQueriedAt
              ? formatRelativeTime(lastQueriedAt, now, t)
              : t("usage.never", { defaultValue: "从未更新" })}
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              refetch();
            }}
            disabled={loading}
            className="p-1 rounded hover:bg-muted transition-colors disabled:opacity-50 flex-shrink-0 text-muted-foreground"
            title={t("usage.refreshUsage")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
        {/* 第二行：tier 徽章（复用官方订阅的 TierBadge） */}
        <div className="flex items-center gap-2">
          {(() => {
            const tiers = usageDataList.map((d) => toQuotaTier(d));
            const planLabel = tiers[0]?.planLabel;
            return (
              <>
                {planLabel && (
                  <span className="font-semibold text-muted-foreground">
                    💰 {planLabel}
                  </span>
                )}
                {tiers.map((tier, index) => (
                  <TierBadge key={index} tier={tier} t={t} />
                ))}
              </>
            );
          })()}
        </div>
      </div>
    );
  }

  // ── 通用用量：内联模式（原有逻辑） ──
  if (inline) {
    const firstUsage = usageDataList[0];
    const isExpired = firstUsage.isValid === false;

    return (
      <div className="flex flex-col items-end gap-1 text-xs whitespace-nowrap flex-shrink-0">
        {/* 第一行：更新时间和刷新按钮 */}
        <div className="flex items-center gap-2 justify-end">
          {/* 上次查询时间 */}
          <span className="text-[10px] text-muted-foreground/70 flex items-center gap-1">
            <Clock size={10} />
            {lastQueriedAt
              ? formatRelativeTime(lastQueriedAt, now, t)
              : t("usage.never", { defaultValue: "从未更新" })}
          </span>

          {/* 刷新按钮 */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              refetch();
            }}
            disabled={loading}
            className="p-1 rounded hover:bg-muted transition-colors disabled:opacity-50 flex-shrink-0 text-muted-foreground"
            title={t("usage.refreshUsage")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>

        {/* 第二行：用量和剩余 */}
        {isOpencodeGo && opencodeGoWindows.length > 0 ? (
          <div
            className="grid gap-x-3 gap-y-0.5 text-xs"
            style={{ gridTemplateColumns: "auto auto auto auto" }}
          >
            {opencodeGoWindows.map((window) => (
              <OpencodeGoWindowBadge key={window.label} window={window} />
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {/* 已用 */}
            {firstUsage.used !== undefined && (
              <div className="flex items-center gap-0.5">
                <span className="text-gray-500 dark:text-gray-400">
                  {t("usage.used")}
                </span>
                <span className="tabular-nums text-gray-600 dark:text-gray-400 font-medium">
                  {firstUsage.used.toFixed(2)}
                </span>
              </div>
            )}

            {/* 剩余 */}
            {firstUsage.remaining !== undefined && (
              <div className="flex items-center gap-0.5">
                <span className="text-gray-500 dark:text-gray-400">
                  {t("usage.remaining")}
                </span>
                <span
                  className={`font-semibold tabular-nums ${
                    isExpired
                      ? "text-red-500 dark:text-red-400"
                      : firstUsage.remaining <
                          (firstUsage.total || firstUsage.remaining) * 0.1
                        ? "text-orange-500 dark:text-orange-400"
                        : "text-green-600 dark:text-green-400"
                  }`}
                >
                  {firstUsage.remaining.toFixed(2)}
                </span>
              </div>
            )}

            {/* 单位 */}
            {firstUsage.unit && (
              <span className="text-gray-500 dark:text-gray-400">
                {firstUsage.unit}
              </span>
            )}

            {/* 扩展字段 extra */}
            {firstUsage.extra && (
              <span
                className="text-gray-500 dark:text-gray-400 truncate max-w-[150px]"
                title={firstUsage.extra}
              >
                {firstUsage.extra}
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-border-default bg-card px-4 py-3 shadow-sm">
      {/* 标题行：包含刷新按钮和自动查询时间 */}
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">
          {t("usage.planUsage")}
        </span>
        <div className="flex items-center gap-2">
          {/* 自动查询时间提示 */}
          {lastQueriedAt && (
            <span className="text-[10px] text-muted-foreground/70 flex items-center gap-1">
              <Clock size={10} />
              {formatRelativeTime(lastQueriedAt, now, t)}
            </span>
          )}
          <button
            onClick={() => refetch()}
            disabled={loading}
            className="p-1 rounded hover:bg-muted transition-colors disabled:opacity-50"
            title={t("usage.refreshUsage")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* 套餐列表 */}
      <div className="flex flex-col gap-3">
        {isOpencodeGo && opencodeGoWindows.length > 0 ? (
          <OpencodeGoPlanItem
            data={usageDataList[0]}
            windows={opencodeGoWindows}
          />
        ) : (
          usageDataList.map((usageData, index) => (
            <UsagePlanItem key={index} data={usageData} />
          ))
        )}
      </div>
    </div>
  );
};

// ── 通用用量组件 ────────────────────────────────────────────

const OpencodeGoWindowBadge: React.FC<{
  window: OpencodeGoUsageWindow;
}> = ({ window }) => {
  const { t } = useTranslation();
  const isLow = window.remaining < window.total * 0.1;
  const labelKey = getWindowLabelI18nKey(window.label);
  const label = labelKey !== window.label ? t(labelKey) : window.label;
  const remaining = window.remaining.toFixed(0);
  const resetIn = (window.resetIn?.replace(/^▼/, "") ?? "").trim();

  return (
    <>
      <span className="tabular-nums text-right whitespace-nowrap">
        {label}
      </span>
      <span className="whitespace-nowrap">{t("usage.remaining")}</span>
      <span
        className={`tabular-nums font-semibold text-right whitespace-nowrap ${
          isLow
            ? "text-orange-500 dark:text-orange-400"
            : "text-green-600 dark:text-green-400"
        }`}
      >
        {remaining}
        {window.unit}
      </span>
      <span className="tabular-nums whitespace-nowrap">
        {resetIn ? ` [${resetIn}]` : ""}
      </span>
    </>
  );
};

const OpencodeGoPlanItem: React.FC<{
  data: UsageData;
  windows: OpencodeGoUsageWindow[];
}> = ({ data, windows }) => {
  const { t } = useTranslation();

  return (
    <div className="flex items-start gap-3">
      <div
        className="text-xs text-gray-500 dark:text-gray-400 min-w-0"
        style={{ width: "25%" }}
      >
        <span className="font-medium truncate block" title={data.planName}>
          💰 {data.planName || "OpenCode GO"}
        </span>
      </div>

      <div className="flex-1 flex flex-col gap-2">
        {windows.map((window) => {
          const isLow = window.remaining < window.total * 0.1;
          return (
            <div key={window.label} className="flex items-center gap-3 text-xs">
              <div className="text-gray-500 dark:text-gray-400 font-medium w-16 flex-shrink-0">
                {window.label}
              </div>
              <div className="flex-1 h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    window.used >= USAGE_CRITICAL_THRESHOLD
                      ? "bg-red-500"
                      : window.used >= USAGE_WARNING_THRESHOLD
                        ? "bg-orange-500"
                        : "bg-green-500"
                  }`}
                  style={{ width: `${Math.min(window.used, 100)}%` }}
                />
              </div>
              <div className="flex items-center justify-end gap-2 flex-shrink-0 w-44">
                <span className="text-gray-500 dark:text-gray-400">
                  {t("usage.used")}
                </span>
                <span className="tabular-nums text-gray-600 dark:text-gray-400">
                  {window.used.toFixed(0)}
                  {window.unit}
                </span>
                <span className="text-gray-500 dark:text-gray-400">
                  {t("usage.remaining")}
                </span>
                <span
                  className={`font-semibold tabular-nums ${
                    isLow
                      ? "text-orange-500 dark:text-orange-400"
                      : "text-green-600 dark:text-green-400"
                  }`}
                >
                  {window.remaining.toFixed(0)}
                  {window.unit}
                </span>
                {window.resetIn && (
                  <span className="text-muted-foreground/60">
                    {window.resetIn}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// 单个套餐数据展示组件
const UsagePlanItem: React.FC<{ data: UsageData }> = ({ data }) => {
  const { t } = useTranslation();
  const {
    planName,
    extra,
    isValid,
    invalidMessage,
    total,
    used,
    remaining,
    unit,
  } = data;

  // 判断套餐是否失效（isValid 为 false 或未定义时视为有效）
  const isExpired = isValid === false;

  return (
    <div className="flex items-center gap-3">
      {/* 标题部分：25% */}
      <div
        className="text-xs text-gray-500 dark:text-gray-400 min-w-0"
        style={{ width: "25%" }}
      >
        {planName ? (
          <span
            className={`font-medium truncate block ${isExpired ? "text-red-500 dark:text-red-400" : ""}`}
            title={planName}
          >
            💰 {planName}
          </span>
        ) : (
          <span className="opacity-50">—</span>
        )}
      </div>

      {/* 扩展字段：30% */}
      <div
        className="text-xs text-gray-500 dark:text-gray-400 min-w-0 flex items-center gap-2"
        style={{ width: "30%" }}
      >
        {extra && (
          <span
            className={`truncate ${isExpired ? "text-red-500 dark:text-red-400" : ""}`}
            title={extra}
          >
            {extra}
          </span>
        )}
        {isExpired && (
          <span className="text-red-500 dark:text-red-400 font-medium text-[10px] px-1.5 py-0.5 bg-red-50 dark:bg-red-900/20 rounded flex-shrink-0">
            {invalidMessage || t("usage.invalid")}
          </span>
        )}
      </div>

      {/* 用量信息：45% */}
      <div
        className="flex items-center justify-end gap-2 text-xs flex-shrink-0"
        style={{ width: "45%" }}
      >
        {/* 总额度 */}
        {total !== undefined && (
          <>
            <span className="text-gray-500 dark:text-gray-400">
              {t("usage.total")}
            </span>
            <span className="tabular-nums text-gray-600 dark:text-gray-400">
              {total === -1 ? "∞" : total.toFixed(2)}
            </span>
            <span className="text-gray-400 dark:text-gray-600">|</span>
          </>
        )}

        {/* 已用额度 */}
        {used !== undefined && (
          <>
            <span className="text-gray-500 dark:text-gray-400">
              {t("usage.used")}
            </span>
            <span className="tabular-nums text-gray-600 dark:text-gray-400">
              {used.toFixed(2)}
            </span>
            <span className="text-gray-400 dark:text-gray-600">|</span>
          </>
        )}

        {/* 剩余额度 - 突出显示 */}
        {remaining !== undefined && (
          <>
            <span className="text-gray-500 dark:text-gray-400">
              {t("usage.remaining")}
            </span>
            <span
              className={`font-semibold tabular-nums ${
                isExpired
                  ? "text-red-500 dark:text-red-400"
                  : remaining < (total || remaining) * 0.1
                    ? "text-orange-500 dark:text-orange-400"
                    : "text-green-600 dark:text-green-400"
              }`}
            >
              {remaining.toFixed(2)}
            </span>
          </>
        )}

        {unit && (
          <span className="text-gray-500 dark:text-gray-400">{unit}</span>
        )}
      </div>
    </div>
  );
};

// 格式化相对时间
function formatRelativeTime(
  timestamp: number,
  now: number,
  t: (key: string, options?: { count?: number }) => string,
): string {
  const diff = Math.floor((now - timestamp) / 1000); // 秒

  if (diff < 60) {
    return t("usage.justNow");
  } else if (diff < 3600) {
    const minutes = Math.floor(diff / 60);
    return t("usage.minutesAgo", { count: minutes });
  } else if (diff < 86400) {
    const hours = Math.floor(diff / 3600);
    return t("usage.hoursAgo", { count: hours });
  } else {
    const days = Math.floor(diff / 86400);
    return t("usage.daysAgo", { count: days });
  }
}

export default UsageFooter;
