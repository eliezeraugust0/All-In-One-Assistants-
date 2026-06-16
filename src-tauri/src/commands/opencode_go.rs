use crate::provider::UsageResult;

#[tauri::command]
pub async fn get_opencode_go_quota(
    workspace_id: String,
    auth_cookie: String,
) -> Result<UsageResult, String> {
    Ok(crate::services::opencode_go::get_opencode_go_quota(&workspace_id, &auth_cookie).await)
}
