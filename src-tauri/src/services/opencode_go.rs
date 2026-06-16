//! OpenCode Go 套餐用量查询服务
//!
//! 爬取 opencode.ai/workspace/{id}/go Dashboard 页面，解析 SolidJS SSR 输出，
//! 获取 rolling (~5h) / weekly / monthly 三个时间窗口的用量百分比。
//!
//! 认证方式：workspaceId + authCookie（从 frontmatter Cookie 传入）。

use crate::provider::{UsageData, UsageResult};
use regex::Regex;
use std::sync::LazyLock;
use std::time::Duration;

const DASHBOARD_URL_PREFIX: &str = "https://opencode.ai/workspace/";
const DASHBOARD_URL_SUFFIX: &str = "/go";
const USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36 OPR/132.0.0.0";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_WORKSPACE_ID_LEN: usize = 256;
const MAX_AUTH_COOKIE_LEN: usize = 8192;

// ── Error helpers ──────────────────────────────────────────

fn make_error(msg: impl Into<String>) -> UsageResult {
    UsageResult {
        success: false,
        data: None,
        error: Some(msg.into()),
    }
}

// ── SolidJS SSR 正则解析 ──────────────────────────────────

/// 尝试两种字段顺序匹配 SolidJS SSR hydrate 输出。
/// 字段 `usagePercent` 和 `resetInSec` 的顺序可能互换（SolidJS 非确定性序列化）。
struct ScrapedWindow {
    usage_percent: f64,
    reset_in_sec: u64,
}

struct UsageWindowData {
    label: &'static str,
    usage_percent: f64,
    reset_in_sec: u64,
}

// ── Cached regexes (compiled once, reused across all queries) ──

fn build_re(window_label: &str) -> (Regex, Regex) {
    // usagePercent 在前
    let pct_first = Regex::new(
        &format!(
            r"{usage}:\$R\[\d+\]=\{{[^}}]*usagePercent:(-?\d+(?:\.\d+)?)[^}}]*resetInSec:(-?\d+(?:\.\d+)?)[^}}]*\}}",
            usage = regex::escape(window_label),
        )
    ).expect("invalid regex");

    // resetInSec 在前
    let reset_first = Regex::new(
        &format!(
            r"{usage}:\$R\[\d+\]=\{{[^}}]*resetInSec:(-?\d+(?:\.\d+)?)[^}}]*usagePercent:(-?\d+(?:\.\d+)?)[^}}]*\}}",
            usage = regex::escape(window_label),
        )
    ).expect("invalid regex");

    (pct_first, reset_first)
}

static ROLLING_RE: LazyLock<(Regex, Regex)> = LazyLock::new(|| build_re("rollingUsage"));
static WEEKLY_RE: LazyLock<(Regex, Regex)> = LazyLock::new(|| build_re("weeklyUsage"));
static MONTHLY_RE: LazyLock<(Regex, Regex)> = LazyLock::new(|| build_re("monthlyUsage"));

fn get_compiled_re(label: &str) -> &'static (Regex, Regex) {
    match label {
        "rollingUsage" => &ROLLING_RE,
        "weeklyUsage" => &WEEKLY_RE,
        "monthlyUsage" => &MONTHLY_RE,
        _ => unreachable!("unknown window label: {label}"),
    }
}

fn match_window(html: &str, label: &str) -> Option<ScrapedWindow> {
    let (re_pct, re_reset) = get_compiled_re(label);

    // Try usagePercent first ordering
    if let Some(caps) = re_pct.captures(html) {
        let usage_percent: f64 = caps.get(1)?.as_str().parse().ok()?;
        let reset_in_sec: u64 = caps.get(2)?.as_str().parse().ok()?;
        return Some(ScrapedWindow {
            usage_percent,
            reset_in_sec,
        });
    }

    // Try resetInSec first ordering
    if let Some(caps) = re_reset.captures(html) {
        let reset_in_sec: u64 = caps.get(1)?.as_str().parse().ok()?;
        let usage_percent: f64 = caps.get(2)?.as_str().parse().ok()?;
        return Some(ScrapedWindow {
            usage_percent,
            reset_in_sec,
        });
    }

    None
}

fn parse_usage_result_from_html(html: &str) -> UsageResult {
    // 解析三个窗口
    let rolling = match_window(html, "rollingUsage");
    let weekly = match_window(html, "weeklyUsage");
    let monthly = match_window(html, "monthlyUsage");

    if rolling.is_none() && weekly.is_none() && monthly.is_none() {
        return make_error(
            "Could not parse any OpenCode Go dashboard usage windows (rollingUsage, weeklyUsage, monthlyUsage)",
        );
    }

    let windows = collect_matched_windows(rolling, weekly, monthly);

    let primary = &windows[0];
    let usage = clamp_usage_percent(primary.usage_percent);
    let remaining = 100.0 - usage;
    let windows_json: Vec<serde_json::Value> = windows
        .iter()
        .map(|window| {
            let usage = clamp_usage_percent(window.usage_percent);
            serde_json::json!({
                "label": window.label,
                "used": usage,
                "remaining": 100.0 - usage,
                "total": 100.0,
                "unit": "%",
                "resetIn": format_countdown(window.reset_in_sec),
            })
        })
        .collect();
    let extra = serde_json::json!({ "opencodeGoWindows": windows_json }).to_string();

    UsageResult {
        success: true,
        data: Some(vec![UsageData {
            plan_name: Some("OpenCode GO".to_string()),
            extra: Some(extra),
            is_valid: Some(true),
            invalid_message: None,
            total: Some(100.0),
            used: Some(usage),
            remaining: Some(remaining),
            unit: Some("%".to_string()),
        }]),
        error: None,
    }
}

fn collect_matched_windows(
    rolling: Option<ScrapedWindow>,
    weekly: Option<ScrapedWindow>,
    monthly: Option<ScrapedWindow>,
) -> Vec<UsageWindowData> {
    let mut windows = Vec::with_capacity(3);

    if let Some(w) = rolling {
        windows.push(UsageWindowData {
            label: "5h",
            usage_percent: w.usage_percent,
            reset_in_sec: w.reset_in_sec,
        });
    }

    if let Some(w) = weekly {
        windows.push(UsageWindowData {
            label: "Weekly",
            usage_percent: w.usage_percent,
            reset_in_sec: w.reset_in_sec,
        });
    }

    if let Some(w) = monthly {
        windows.push(UsageWindowData {
            label: "Monthly",
            usage_percent: w.usage_percent,
            reset_in_sec: w.reset_in_sec,
        });
    }

    windows
}

/// Clamp usage percent to [0, 100] with a warning when out-of-range values are detected.
fn clamp_usage_percent(raw: f64) -> f64 {
    // clamp panics on NaN or min > max; parsed f64 from the regex is never NaN.
    let clamped = raw.clamp(0.0, 100.0);
    if (raw - clamped).abs() > f64::EPSILON {
        log::warn!(
            "OpenCode Go usage percent {raw} out of range, clamped to {clamped}"
        );
    }
    clamped
}

// ── 倒计时格式化 ──────────────────────────────────────────

fn format_countdown(seconds: u64) -> String {
    if seconds == 0 {
        return String::new();
    }
    let hours = seconds / 3600;
    let minutes = (seconds % 3600) / 60;

    if hours >= 24 {
        let days = hours / 24;
        format!("▼{days}d{}h", hours % 24)
    } else if hours > 0 {
        format!("▼{hours}h{minutes}m")
    } else if minutes == 0 {
        "▼<1m".to_string()
    } else {
        format!("▼{minutes}m")
    }
}

fn build_cookie_header(auth_cookie: &str) -> String {
    let trimmed = auth_cookie.trim();
    if trimmed.contains('=') || trimmed.contains(';') {
        trimmed.to_string()
    } else {
        format!("auth={trimmed}")
    }
}

// ── 主查询函数 ────────────────────────────────────────────

pub async fn get_opencode_go_quota(workspace_id: &str, auth_cookie: &str) -> UsageResult {
    let ws = workspace_id.trim();
    let cookie = auth_cookie.trim();

    if ws.is_empty() || cookie.is_empty() {
        return make_error("OpenCode Go workspace ID and auth cookie must not be empty");
    }
    if ws.len() > MAX_WORKSPACE_ID_LEN {
        return make_error(format!(
            "OpenCode Go workspace ID exceeds {MAX_WORKSPACE_ID_LEN} characters"
        ));
    }
    if cookie.len() > MAX_AUTH_COOKIE_LEN {
        return make_error(format!(
            "OpenCode Go auth cookie exceeds {MAX_AUTH_COOKIE_LEN} characters"
        ));
    }

    let url = format!(
        "{}{}{}",
        DASHBOARD_URL_PREFIX,
        urlencoding(workspace_id),
        DASHBOARD_URL_SUFFIX,
    );

    let client = crate::proxy::http_client::get();

    let resp = match client
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .header("Accept", "text/html")
        .header("Cookie", build_cookie_header(auth_cookie))
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return make_error(format!("Failed to fetch OpenCode Go dashboard: {e}")),
    };

    let status = resp.status();
    if !status.is_success() {
        // Read body for server-side logging only — never echo to frontend.
        let body = match resp.text().await {
            Ok(b) => b,
            Err(e) => format!("(failed to read error body: {e})"),
        };
        log::warn!(
            "OpenCode Go dashboard HTTP {status} for workspace {workspace_id}: {}",
            body.chars().take(500).collect::<String>()
        );
        return make_error(format!(
            "OpenCode Go dashboard returned HTTP {status}"
        ));
    }

    let html = match resp.text().await {
        Ok(h) => h,
        Err(e) => return make_error(format!("Failed to read response body: {e}")),
    };

    parse_usage_result_from_html(&html)
}

/// Simple URL encoding for workspace ID (only encode what's needed for a path segment).
fn urlencoding(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                result.push(byte as char);
            }
            _ => {
                result.push_str(&format!("%{:02X}", byte));
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_urlencoding() {
        assert_eq!(urlencoding("ws_abc123"), "ws_abc123");
        assert_eq!(urlencoding("a b"), "a%20b");
        assert_eq!(urlencoding("foo/bar"), "foo%2Fbar");
        // Literal % correctly encoded as %25 (not left as-is)
        assert_eq!(urlencoding("100%"), "100%25");
        assert_eq!(urlencoding("ws_%2Fid"), "ws_%252Fid"); // %2F literal preserved
    }

    #[test]
    fn test_format_countdown() {
        assert_eq!(format_countdown(0), "");
        assert_eq!(format_countdown(30), "▼<1m");
        assert_eq!(format_countdown(300), "▼5m");
        assert_eq!(format_countdown(3661), "▼1h1m");
        assert_eq!(format_countdown(90000), "▼1d1h"); // 25 hours
        assert_eq!(format_countdown(172800), "▼2d0h"); // 48 hours
    }

    #[test]
    fn test_build_cookie_header_accepts_auth_value_or_full_cookie() {
        assert_eq!(build_cookie_header("abc123"), "auth=abc123");
        assert_eq!(
            build_cookie_header("auth=abc123; other=value"),
            "auth=abc123; other=value"
        );
    }

    #[test]
    fn test_match_window_rolling() {
        let html = r#"MORE HTML rollingUsage:$R[42]={usagePercent:75.5,resetInSec:3600}MORE HTML"#;
        let result = match_window(html, "rollingUsage");
        assert!(result.is_some());
        let w = result.unwrap();
        assert!((w.usage_percent - 75.5).abs() < 0.01);
        assert_eq!(w.reset_in_sec, 3600);
    }

    #[test]
    fn test_match_window_reversed_order() {
        let html = r#"MORE HTML rollingUsage:$R[7]={resetInSec:7200,usagePercent:50}MORE HTML"#;
        let result = match_window(html, "rollingUsage");
        assert!(result.is_some());
        let w = result.unwrap();
        assert!((w.usage_percent - 50.0).abs() < 0.01);
        assert_eq!(w.reset_in_sec, 7200);
    }

    #[test]
    fn test_match_window_all_three() {
        let html = r#"
            rollingUsage:$R[1]={usagePercent:10,resetInSec:100}
            weeklyUsage:$R[2]={usagePercent:20,resetInSec:200}
            monthlyUsage:$R[3]={usagePercent:30,resetInSec:300}
        "#;
        assert!(match_window(html, "rollingUsage").is_some());
        assert!(match_window(html, "weeklyUsage").is_some());
        assert!(match_window(html, "monthlyUsage").is_some());
    }

    #[test]
    fn test_match_window_no_match() {
        let html = r#"no usage data here"#;
        assert!(match_window(html, "rollingUsage").is_none());
    }

    #[test]
    fn test_match_window_negative() {
        // Some SolidJS SSR may produce negative percent values
        let html = r#"rollingUsage:$R[1]={usagePercent:-1,resetInSec:3600}"#;
        let result = match_window(html, "rollingUsage");
        assert!(result.is_some());
        let w = result.unwrap();
        assert!((w.usage_percent - (-1.0)).abs() < 0.01);
        assert_eq!(w.reset_in_sec, 3600);
    }

    #[test]
    fn test_parse_usage_result_groups_go_windows_into_one_plan() {
        let html = r#"
            rollingUsage:$R[1]={usagePercent:10,resetInSec:100}
            weeklyUsage:$R[2]={usagePercent:20,resetInSec:200}
            monthlyUsage:$R[3]={usagePercent:30,resetInSec:300}
        "#;

        let result = parse_usage_result_from_html(html);

        assert!(result.success);
        let data = result.data.expect("usage data should be present");
        assert_eq!(data.len(), 1);
        assert_eq!(data[0].plan_name.as_deref(), Some("OpenCode GO"));
        assert_eq!(data[0].unit.as_deref(), Some("%"));
        assert_eq!(data[0].total, Some(100.0));
        assert_eq!(data[0].used, Some(10.0));
        assert_eq!(data[0].remaining, Some(90.0));

        let extra = data[0].extra.as_deref().expect("window data in extra");
        assert!(extra.contains(r#""label":"5h""#));
        assert!(extra.contains(r#""label":"Weekly""#));
        assert!(extra.contains(r#""label":"Monthly""#));
        assert!(extra.contains(r#""resetIn":"▼3m""#));
    }
}
