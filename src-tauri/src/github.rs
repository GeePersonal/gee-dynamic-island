//! GitHub integration for Prism AI.
//!
//! Two kinds of tools are exposed to the model:
//! - **Read tools** run immediately inside the chat tool-call loop (list repos,
//!   issues, PRs, notifications, commits, files, search).
//! - **Write tools** never run from the model. They are validated and returned to
//!   the UI as pending actions; the user must approve each one, which then calls
//!   [`execute_write`] through the `github_execute_action` command.
//!
//! Auth: `GITHUB_TOKEN` / `GH_TOKEN` env var, falling back to `gh auth token`
//! (GitHub CLI). The token is never written to disk or sent to the model.

use once_cell::sync::Lazy;
use reqwest::{Client, Method, Url};
use serde_json::{json, Map, Value};
use std::sync::Mutex;
use std::time::Duration;

const API_BASE: &str = "https://api.github.com";
const MAX_TOOL_RESULT_CHARS: usize = 2500;
const MAX_LIST_LIMIT: u64 = 30;
const DEFAULT_LIST_LIMIT: u64 = 10;

static GH_CLIENT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Pillar-Prism")
        .build()
        .expect("failed to build GitHub HTTP client")
});

/// Token from `gh auth token`, cached so we don't spawn a process per request.
/// Env-var tokens are read fresh each time (cheap, and lets the user change them).
static GH_CLI_TOKEN: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));

const NOT_CONNECTED: &str = "GitHub is not connected. Set the GITHUB_TOKEN environment variable \
(a personal access token) or sign in with the GitHub CLI (`gh auth login`), then restart Pillar.";

// =============================================================================
// Auth + HTTP
// =============================================================================

fn env_token() -> Option<String> {
    ["GITHUB_TOKEN", "GH_TOKEN"]
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .map(|value| value.trim().to_string())
        .find(|value| !value.is_empty())
}

fn read_gh_cli_token() -> Option<String> {
    let mut cmd = std::process::Command::new("gh");
    cmd.args(["auth", "token"]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (!token.is_empty()).then_some(token)
}

async fn resolve_token() -> Result<String, String> {
    if let Some(token) = env_token() {
        return Ok(token);
    }
    if let Some(token) = GH_CLI_TOKEN.lock().ok().and_then(|guard| guard.clone()) {
        return Ok(token);
    }
    let token = tauri::async_runtime::spawn_blocking(read_gh_cli_token)
        .await
        .ok()
        .flatten()
        .ok_or_else(|| NOT_CONNECTED.to_string())?;
    if let Ok(mut guard) = GH_CLI_TOKEN.lock() {
        *guard = Some(token.clone());
    }
    Ok(token)
}

fn forget_cached_token() {
    if let Ok(mut guard) = GH_CLI_TOKEN.lock() {
        *guard = None;
    }
}

async fn api(
    method: Method,
    path: &str,
    query: &[(&str, String)],
    body: Option<Value>,
) -> Result<Value, String> {
    let token = resolve_token().await?;
    let mut url = Url::parse(&format!("{API_BASE}{path}")).map_err(|e| format!("Bad GitHub URL: {e}"))?;
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }

    let is_put = method == Method::PUT;
    let mut request = GH_CLIENT
        .request(method, url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(body) = body {
        request = request.json(&body);
    } else if is_put {
        // GitHub requires Content-Length: 0 on body-less PUTs (e.g. starring).
        request = request.header("Content-Length", "0");
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    let status = response.status();

    if status.as_u16() == 401 {
        forget_cached_token();
        return Err("GitHub rejected the token (401). Re-run `gh auth login` or update GITHUB_TOKEN.".into());
    }
    if status.as_u16() == 204 {
        return Ok(json!({ "ok": true }));
    }

    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let message = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| truncate(&text, 200));
        return Err(format!("GitHub API error ({}): {message}", status.as_u16()));
    }
    if text.trim().is_empty() {
        return Ok(json!({ "ok": true }));
    }
    serde_json::from_str(&text).map_err(|e| format!("Invalid GitHub response: {e}"))
}

/// Signed-in user's login, cached so bare repo names ("pillar") can be resolved
/// to "login/pillar" without an extra model round-trip.
static LOGIN_CACHE: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));

async fn my_login() -> Result<String, String> {
    if let Some(login) = LOGIN_CACHE.lock().ok().and_then(|guard| guard.clone()) {
        return Ok(login);
    }
    let me = api(Method::GET, "/user", &[], None).await?;
    let login = me
        .get("login")
        .and_then(Value::as_str)
        .ok_or("Could not determine your GitHub login.")?
        .to_string();
    if let Ok(mut guard) = LOGIN_CACHE.lock() {
        *guard = Some(login.clone());
    }
    Ok(login)
}

/// If `args.repo` is a bare name ("Storemart-Backend"), prefix the user's login.
/// Also normalizes repos inside `add_tasks` items. Safe to call on any tool args.
pub async fn normalize_repo_args(args: &mut Value) {
    async fn fix(value: &mut Value) {
        let Some(repo) = value.get("repo").and_then(Value::as_str).map(str::trim) else { return };
        if repo.is_empty() || repo.contains('/') {
            return;
        }
        if let Ok(login) = my_login().await {
            let full = format!("{login}/{repo}");
            value["repo"] = Value::String(full);
        }
    }
    fix(args).await;
    if let Some(items) = args.get_mut("tasks").and_then(Value::as_array_mut) {
        for item in items.iter_mut() {
            fix(item).await;
        }
    }
}

/// Resolves a milestone given as a number ("3") or title ("M0", "M0 - Scaffold").
/// A short name matches a title that starts with it followed by a non-alphanumeric
/// character, so "M1" matches "M1 - Accounts" but not "M10 - Security".
async fn resolve_milestone(repo: &str, wanted: &str) -> Result<(u64, String), String> {
    let wanted = wanted.trim();
    let milestones = api(
        Method::GET,
        &format!("/repos/{repo}/milestones"),
        &[("state", "all".into()), ("per_page", "100".into())],
        None,
    )
    .await?;
    let items = as_items(&milestones);
    let entry = |m: &Value| {
        Some((
            m.get("number").and_then(Value::as_u64)?,
            m.get("title").and_then(Value::as_str)?.to_string(),
        ))
    };
    let all: Vec<(u64, String)> = items.iter().filter_map(entry).collect();
    let lower = wanted.to_lowercase();

    if let Some(found) = all.iter().find(|(_, title)| title.to_lowercase() == lower) {
        return Ok(found.clone());
    }
    if let Some(found) = all.iter().find(|(_, title)| {
        let t = title.to_lowercase();
        t.starts_with(&lower) && t[lower.len()..].chars().next().map_or(true, |c| !c.is_alphanumeric())
    }) {
        return Ok(found.clone());
    }
    if let Ok(number) = wanted.trim_start_matches('#').parse::<u64>() {
        if let Some(found) = all.iter().find(|(n, _)| *n == number) {
            return Ok(found.clone());
        }
    }
    let names = all.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join(", ");
    Err(format!("No milestone matching \"{wanted}\" in {repo}. Milestones: {names}"))
}

// =============================================================================
// Argument helpers (all model/UI input is untrusted)
// =============================================================================

fn truncate(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut out: String = value.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'
}

/// Validates `owner/name`. Rejects anything that could escape the URL path.
fn arg_repo(args: &Value) -> Result<String, String> {
    let raw = args.get("repo").and_then(Value::as_str).unwrap_or("").trim();
    let raw = raw
        .trim_start_matches("https://github.com/")
        .trim_end_matches('/')
        .trim_end_matches(".git");
    let mut parts = raw.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err("`repo` must be in the form owner/name.".into());
    };
    let valid = |s: &str| !s.is_empty() && s != "." && s != ".." && s.chars().all(is_name_char);
    if !valid(owner) || !valid(name) {
        return Err("`repo` must be in the form owner/name.".into());
    }
    Ok(format!("{owner}/{name}"))
}

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn arg_required_str(args: &Value, key: &str, max_chars: usize) -> Result<String, String> {
    arg_str(args, key)
        .map(|s| truncate(&s, max_chars))
        .ok_or_else(|| format!("`{key}` is required."))
}

fn arg_number(args: &Value, key: &str) -> Result<u64, String> {
    let value = args.get(key);
    value
        .and_then(Value::as_u64)
        .or_else(|| value.and_then(Value::as_str).and_then(|s| s.trim().trim_start_matches('#').parse().ok()))
        .filter(|n| *n > 0)
        .ok_or_else(|| format!("`{key}` must be a positive issue/PR number."))
}

fn arg_limit(args: &Value) -> u64 {
    args.get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_LIST_LIMIT)
        .clamp(1, MAX_LIST_LIMIT)
}

fn arg_state(args: &Value, allowed: &[&str], default: &str) -> String {
    arg_str(args, "state")
        .map(|s| s.to_lowercase())
        .filter(|s| allowed.contains(&s.as_str()))
        .unwrap_or_else(|| default.to_string())
}

fn arg_bool(args: &Value, key: &str, default: bool) -> bool {
    match args.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => matches!(s.trim().to_lowercase().as_str(), "true" | "yes" | "1"),
        _ => default,
    }
}

/// Encodes each segment of a repository file path; rejects traversal.
fn encode_file_path(path: &str) -> Result<String, String> {
    let segments: Vec<&str> = path.trim().trim_matches('/').split('/').filter(|s| !s.is_empty()).collect();
    if segments.iter().any(|s| *s == "..") {
        return Err("`path` may not contain `..`.".into());
    }
    let mut out = String::new();
    for segment in segments {
        out.push('/');
        for byte in segment.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                out.push(byte as char);
            } else {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    Ok(out)
}

fn s(value: &Value, key: &str) -> Value {
    value.get(key).cloned().unwrap_or(Value::Null)
}

fn login(value: &Value, key: &str) -> Value {
    value.get(key).and_then(|u| u.get("login")).cloned().unwrap_or(Value::Null)
}

fn labels(value: &Value) -> Value {
    Value::Array(
        value
            .get("labels")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(|l| l.get("name").cloned()).collect())
            .unwrap_or_default(),
    )
}

fn first_line(value: &Value) -> String {
    value.as_str().unwrap_or("").lines().next().unwrap_or("").to_string()
}

fn as_items(value: &Value) -> Vec<Value> {
    value.as_array().cloned().unwrap_or_default()
}

// =============================================================================
// Tool definitions
// =============================================================================

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": required,
            }
        }
    })
}

fn repo_prop() -> Value {
    json!({ "type": "string", "description": "owner/name, or just name for the user's own repo" })
}

fn limit_prop() -> Value {
    json!({ "type": "integer", "description": "Max results (1-30, default 10)" })
}

pub const WRITE_TOOLS: &[&str] = &[
    "github_create_issue",
    "github_comment",
    "github_set_issue_state",
    "github_merge_pull",
    "github_create_repo",
    "github_star_repo",
];

pub fn is_write_tool(name: &str) -> bool {
    WRITE_TOOLS.contains(&name)
}

pub fn tool_definitions(include_writes: bool) -> Vec<Value> {
    let mut tools = vec![
        tool("github_me", "Get the signed-in GitHub user's profile.", json!({}), &[]),
        tool(
            "github_list_repos",
            "List repositories the user owns or collaborates on, most recently updated first.",
            json!({ "limit": limit_prop() }),
            &[],
        ),
        tool("github_get_repo", "Get details for one repository.", json!({ "repo": repo_prop() }), &["repo"]),
        tool(
            "github_list_issues",
            "List issues (not PRs) in a repository.",
            json!({
                "repo": repo_prop(),
                "state": { "type": "string", "enum": ["open", "closed", "all"] },
                "milestone": { "type": "string", "description": "Milestone title or number, e.g. 'M0'" },
                "limit": limit_prop()
            }),
            &["repo"],
        ),
        tool(
            "github_list_pulls",
            "List pull requests in a repository.",
            json!({
                "repo": repo_prop(),
                "state": { "type": "string", "enum": ["open", "closed", "all"] },
                "limit": limit_prop()
            }),
            &["repo"],
        ),
        tool(
            "github_get_issue",
            "Get one issue or pull request (title, body, state, recent comments).",
            json!({ "repo": repo_prop(), "number": { "type": "integer" } }),
            &["repo", "number"],
        ),
        tool(
            "github_list_commits",
            "List recent commits in a repository.",
            json!({
                "repo": repo_prop(),
                "branch": { "type": "string", "description": "Branch name (default branch if omitted)" },
                "limit": limit_prop()
            }),
            &["repo"],
        ),
        tool(
            "github_read_file",
            "Read a file (or list a directory) from a repository.",
            json!({
                "repo": repo_prop(),
                "path": { "type": "string", "description": "File or directory path; empty for repo root" },
                "ref": { "type": "string", "description": "Branch, tag, or commit (optional)" }
            }),
            &["repo"],
        ),
        tool(
            "github_list_notifications",
            "List the user's unread GitHub notifications.",
            json!({ "limit": limit_prop() }),
            &[],
        ),
        tool(
            "github_search",
            "Search GitHub repositories or issues/PRs using GitHub search syntax.",
            json!({
                "kind": { "type": "string", "enum": ["repos", "issues"] },
                "query": { "type": "string", "description": "e.g. 'is:open author:@me' or 'tauri language:rust'" },
                "limit": limit_prop()
            }),
            &["kind", "query"],
        ),
    ];

    if include_writes {
        let note = " Queues the change for the user's approval; it does not run immediately.";
        tools.extend([
            tool(
                "github_create_issue",
                &format!("Create an issue.{note}"),
                json!({
                    "repo": repo_prop(),
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "labels": { "type": "array", "items": { "type": "string" } }
                }),
                &["repo", "title"],
            ),
            tool(
                "github_comment",
                &format!("Comment on an issue or pull request.{note}"),
                json!({ "repo": repo_prop(), "number": { "type": "integer" }, "body": { "type": "string" } }),
                &["repo", "number", "body"],
            ),
            tool(
                "github_set_issue_state",
                &format!("Close or reopen an issue or pull request.{note}"),
                json!({
                    "repo": repo_prop(),
                    "number": { "type": "integer" },
                    "state": { "type": "string", "enum": ["open", "closed"] }
                }),
                &["repo", "number", "state"],
            ),
            tool(
                "github_merge_pull",
                &format!("Merge a pull request.{note}"),
                json!({
                    "repo": repo_prop(),
                    "number": { "type": "integer" },
                    "method": { "type": "string", "enum": ["merge", "squash", "rebase"] }
                }),
                &["repo", "number"],
            ),
            tool(
                "github_create_repo",
                &format!("Create a new repository for the user (private by default).{note}"),
                json!({
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "private": { "type": "boolean" }
                }),
                &["name"],
            ),
            tool(
                "github_star_repo",
                &format!("Star or unstar a repository.{note}"),
                json!({ "repo": repo_prop(), "star": { "type": "boolean", "description": "true to star, false to unstar" } }),
                &["repo"],
            ),
        ]);
    }
    tools
}

// =============================================================================
// Read tools (run automatically)
// =============================================================================

/// Runs a read-only tool and returns a compact JSON string for the model.
pub async fn run_read_tool(name: &str, args: &Value) -> Result<String, String> {
    let result = match name {
        "github_me" => {
            let user = api(Method::GET, "/user", &[], None).await?;
            json!({
                "login": s(&user, "login"), "name": s(&user, "name"),
                "public_repos": s(&user, "public_repos"), "followers": s(&user, "followers"),
                "html_url": s(&user, "html_url"),
            })
        }
        "github_list_repos" => {
            let repos = api(
                Method::GET,
                "/user/repos",
                &[
                    ("sort", "updated".into()),
                    ("per_page", arg_limit(args).to_string()),
                    ("affiliation", "owner,collaborator,organization_member".into()),
                ],
                None,
            )
            .await?;
            Value::Array(
                as_items(&repos)
                    .iter()
                    .map(|r| {
                        json!({
                            "repo": s(r, "full_name"), "private": s(r, "private"),
                            "description": s(r, "description"), "language": s(r, "language"),
                            "stars": s(r, "stargazers_count"), "open_issues": s(r, "open_issues_count"),
                            "updated_at": s(r, "updated_at"),
                        })
                    })
                    .collect(),
            )
        }
        "github_get_repo" => {
            let repo = arg_repo(args)?;
            let r = api(Method::GET, &format!("/repos/{repo}"), &[], None).await?;
            json!({
                "repo": s(&r, "full_name"), "description": s(&r, "description"),
                "private": s(&r, "private"), "default_branch": s(&r, "default_branch"),
                "language": s(&r, "language"), "stars": s(&r, "stargazers_count"),
                "forks": s(&r, "forks_count"), "open_issues_and_prs": s(&r, "open_issues_count"),
                "pushed_at": s(&r, "pushed_at"), "html_url": s(&r, "html_url"),
            })
        }
        "github_list_issues" => {
            let repo = arg_repo(args)?;
            let limit = arg_limit(args);
            let mut query = vec![
                ("state", arg_state(args, &["open", "closed", "all"], "open")),
                // The issues endpoint also returns PRs; over-fetch, then filter them out.
                ("per_page", (limit * 2).min(100).to_string()),
            ];
            if let Some(milestone) = arg_str(args, "milestone") {
                query.push(("milestone", resolve_milestone(&repo, &milestone).await?.0.to_string()));
            }
            let issues = api(Method::GET, &format!("/repos/{repo}/issues"), &query, None).await?;
            Value::Array(
                as_items(&issues)
                    .iter()
                    .filter(|i| i.get("pull_request").is_none())
                    .take(limit as usize)
                    .map(|i| {
                        json!({
                            "number": s(i, "number"), "title": s(i, "title"), "state": s(i, "state"),
                            "author": login(i, "user"), "labels": labels(i),
                            "comments": s(i, "comments"), "updated_at": s(i, "updated_at"),
                        })
                    })
                    .collect(),
            )
        }
        "github_list_pulls" => {
            let repo = arg_repo(args)?;
            let pulls = api(
                Method::GET,
                &format!("/repos/{repo}/pulls"),
                &[
                    ("state", arg_state(args, &["open", "closed", "all"], "open")),
                    ("per_page", arg_limit(args).to_string()),
                ],
                None,
            )
            .await?;
            Value::Array(
                as_items(&pulls)
                    .iter()
                    .map(|p| {
                        json!({
                            "number": s(p, "number"), "title": s(p, "title"), "state": s(p, "state"),
                            "draft": s(p, "draft"), "author": login(p, "user"),
                            "head": p.get("head").map(|h| s(h, "ref")).unwrap_or(Value::Null),
                            "base": p.get("base").map(|b| s(b, "ref")).unwrap_or(Value::Null),
                            "merged_at": s(p, "merged_at"), "updated_at": s(p, "updated_at"),
                        })
                    })
                    .collect(),
            )
        }
        "github_get_issue" => {
            let repo = arg_repo(args)?;
            let number = arg_number(args, "number")?;
            let issue = api(Method::GET, &format!("/repos/{repo}/issues/{number}"), &[], None).await?;
            let comments = api(
                Method::GET,
                &format!("/repos/{repo}/issues/{number}/comments"),
                &[("per_page", "100".into())],
                None,
            )
            .await
            .unwrap_or(Value::Null);
            let recent_comments: Vec<Value> = as_items(&comments)
                .iter()
                .rev()
                .take(5)
                .rev()
                .map(|c| json!({ "author": login(c, "user"), "body": truncate(c.get("body").and_then(Value::as_str).unwrap_or(""), 300) }))
                .collect();
            json!({
                "number": s(&issue, "number"), "title": s(&issue, "title"), "state": s(&issue, "state"),
                "is_pull_request": issue.get("pull_request").is_some(),
                "author": login(&issue, "user"), "labels": labels(&issue),
                "body": truncate(issue.get("body").and_then(Value::as_str).unwrap_or(""), 1200),
                "comment_count": s(&issue, "comments"), "recent_comments": recent_comments,
                "html_url": s(&issue, "html_url"),
            })
        }
        "github_list_commits" => {
            let repo = arg_repo(args)?;
            let mut query = vec![("per_page", arg_limit(args).to_string())];
            if let Some(branch) = arg_str(args, "branch") {
                query.push(("sha", branch));
            }
            let commits = api(Method::GET, &format!("/repos/{repo}/commits"), &query, None).await?;
            Value::Array(
                as_items(&commits)
                    .iter()
                    .map(|c| {
                        let commit = c.get("commit").cloned().unwrap_or(Value::Null);
                        json!({
                            "sha": c.get("sha").and_then(Value::as_str).map(|v| v.chars().take(7).collect::<String>()),
                            "message": first_line(&s(&commit, "message")),
                            "author": commit.get("author").map(|a| s(a, "name")).unwrap_or(Value::Null),
                            "date": commit.get("author").map(|a| s(a, "date")).unwrap_or(Value::Null),
                        })
                    })
                    .collect(),
            )
        }
        "github_read_file" => {
            let repo = arg_repo(args)?;
            let path = encode_file_path(&arg_str(args, "path").unwrap_or_default())?;
            let mut query = Vec::new();
            if let Some(git_ref) = arg_str(args, "ref") {
                query.push(("ref", git_ref));
            }
            let content = api(Method::GET, &format!("/repos/{repo}/contents{path}"), &query, None).await?;
            if let Some(entries) = content.as_array() {
                json!({
                    "type": "directory",
                    "entries": entries.iter().map(|e| json!({ "name": s(e, "name"), "type": s(e, "type") })).collect::<Vec<_>>(),
                })
            } else {
                use base64::Engine;
                let encoded: String = content
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .collect();
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .ok()
                    .and_then(|bytes| String::from_utf8(bytes).ok());
                match decoded {
                    Some(text) => json!({ "type": "file", "path": s(&content, "path"), "text": truncate(&text, 2500) }),
                    None => json!({ "type": "file", "path": s(&content, "path"), "note": "Binary or too large to show.", "size": s(&content, "size") }),
                }
            }
        }
        "github_list_notifications" => {
            let notifications = api(
                Method::GET,
                "/notifications",
                &[("per_page", arg_limit(args).to_string())],
                None,
            )
            .await?;
            Value::Array(
                as_items(&notifications)
                    .iter()
                    .map(|n| {
                        let subject = n.get("subject").cloned().unwrap_or(Value::Null);
                        json!({
                            "repo": n.get("repository").map(|r| s(r, "full_name")).unwrap_or(Value::Null),
                            "type": s(&subject, "type"), "title": s(&subject, "title"),
                            "reason": s(n, "reason"), "updated_at": s(n, "updated_at"),
                        })
                    })
                    .collect(),
            )
        }
        "github_search" => {
            let query = arg_required_str(args, "query", 256)?;
            let kind = arg_str(args, "kind").unwrap_or_else(|| "repos".into());
            let limit = arg_limit(args).to_string();
            if kind == "issues" {
                let found = api(Method::GET, "/search/issues", &[("q", query), ("per_page", limit)], None).await?;
                json!({
                    "total": s(&found, "total_count"),
                    "items": as_items(&s(&found, "items")).iter().map(|i| json!({
                        "repo": i.get("repository_url").and_then(Value::as_str).and_then(|u| u.strip_prefix("https://api.github.com/repos/")),
                        "number": s(i, "number"), "title": s(i, "title"), "state": s(i, "state"),
                        "is_pull_request": i.get("pull_request").is_some(), "author": login(i, "user"),
                    })).collect::<Vec<_>>(),
                })
            } else {
                let found = api(Method::GET, "/search/repositories", &[("q", query), ("per_page", limit)], None).await?;
                json!({
                    "total": s(&found, "total_count"),
                    "items": as_items(&s(&found, "items")).iter().map(|r| json!({
                        "repo": s(r, "full_name"), "description": s(r, "description"),
                        "stars": s(r, "stargazers_count"), "language": s(r, "language"),
                    })).collect::<Vec<_>>(),
                })
            }
        }
        other => return Err(format!("Unknown GitHub tool: {other}")),
    };
    Ok(truncate(&result.to_string(), MAX_TOOL_RESULT_CHARS))
}

// =============================================================================
// Write tools (only after user approval)
// =============================================================================

/// A validated write, ready to show for approval or to execute.
pub struct PlannedWrite {
    /// Cleaned arguments; these (not the raw model output) are what get executed.
    pub args: Value,
    /// Short button-sized label, e.g. "Close #12 in owner/repo".
    pub label: String,
    /// Longer human-readable summary of what will change.
    pub description: String,
}

pub fn plan_write(name: &str, args: &Value) -> Result<PlannedWrite, String> {
    let mut clean = Map::new();
    let planned = match name {
        "github_create_issue" => {
            let repo = arg_repo(args)?;
            let title = arg_required_str(args, "title", 256)?;
            let body = arg_str(args, "body").map(|b| truncate(&b, 6000)).unwrap_or_default();
            let label_list: Vec<String> = args
                .get("labels")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|l| truncate(l.trim(), 50))
                        .filter(|l| !l.is_empty())
                        .take(10)
                        .collect()
                })
                .unwrap_or_default();
            let description = if body.is_empty() {
                format!("New issue in {repo}: \"{title}\"")
            } else {
                format!("New issue in {repo}: \"{title}\"\n{}", truncate(&body, 240))
            };
            clean.insert("repo".into(), json!(repo));
            clean.insert("title".into(), json!(title));
            clean.insert("body".into(), json!(body));
            clean.insert("labels".into(), json!(label_list));
            PlannedWrite { args: Value::Null, label: format!("Create issue in {repo}"), description }
        }
        "github_comment" => {
            let repo = arg_repo(args)?;
            let number = arg_number(args, "number")?;
            let body = arg_required_str(args, "body", 6000)?;
            let description = format!("Comment on {repo}#{number}:\n{}", truncate(&body, 240));
            clean.insert("repo".into(), json!(repo));
            clean.insert("number".into(), json!(number));
            clean.insert("body".into(), json!(body));
            PlannedWrite { args: Value::Null, label: format!("Comment on #{number}"), description }
        }
        "github_set_issue_state" => {
            let repo = arg_repo(args)?;
            let number = arg_number(args, "number")?;
            let state = arg_str(args, "state").map(|s| s.to_lowercase()).unwrap_or_default();
            if state != "open" && state != "closed" {
                return Err("`state` must be open or closed.".into());
            }
            let verb = if state == "closed" { "Close" } else { "Reopen" };
            clean.insert("repo".into(), json!(repo));
            clean.insert("number".into(), json!(number));
            clean.insert("state".into(), json!(state));
            PlannedWrite {
                args: Value::Null,
                label: format!("{verb} #{number}"),
                description: format!("{verb} {repo}#{number}"),
            }
        }
        "github_merge_pull" => {
            let repo = arg_repo(args)?;
            let number = arg_number(args, "number")?;
            let method = arg_str(args, "method")
                .map(|m| m.to_lowercase())
                .filter(|m| ["merge", "squash", "rebase"].contains(&m.as_str()))
                .unwrap_or_else(|| "merge".into());
            clean.insert("repo".into(), json!(repo));
            clean.insert("number".into(), json!(number));
            clean.insert("method".into(), json!(method));
            PlannedWrite {
                args: Value::Null,
                label: format!("Merge PR #{number}"),
                description: format!("Merge pull request {repo}#{number} ({method})"),
            }
        }
        "github_create_repo" => {
            let name_arg = arg_required_str(args, "name", 100)?;
            if !name_arg.chars().all(is_name_char) || name_arg == "." || name_arg == ".." {
                return Err("Repository names may only use letters, numbers, '-', '_' and '.'.".into());
            }
            let private = arg_bool(args, "private", true);
            let description = arg_str(args, "description").map(|d| truncate(&d, 350)).unwrap_or_default();
            clean.insert("name".into(), json!(name_arg));
            clean.insert("private".into(), json!(private));
            clean.insert("description".into(), json!(description));
            PlannedWrite {
                args: Value::Null,
                label: format!("Create repo {name_arg}"),
                description: format!(
                    "Create {} repository \"{name_arg}\"{}",
                    if private { "private" } else { "PUBLIC" },
                    if description.is_empty() { String::new() } else { format!(": {description}") }
                ),
            }
        }
        "github_star_repo" => {
            let repo = arg_repo(args)?;
            let star = arg_bool(args, "star", true);
            clean.insert("repo".into(), json!(repo));
            clean.insert("star".into(), json!(star));
            let verb = if star { "Star" } else { "Unstar" };
            PlannedWrite { args: Value::Null, label: format!("{verb} {repo}"), description: format!("{verb} {repo}") }
        }
        other => return Err(format!("Unknown GitHub write action: {other}")),
    };
    Ok(PlannedWrite { args: Value::Object(clean), ..planned })
}

/// Executes an approved write. Re-validates the arguments, since they come back
/// from the UI.
pub async fn execute_write(name: &str, raw_args: &Value) -> Result<String, String> {
    let planned = plan_write(name, raw_args)?;
    let args = &planned.args;
    let repo = arg_str(args, "repo").unwrap_or_default();

    match name {
        "github_create_issue" => {
            let mut body = json!({ "title": args["title"], "body": args["body"] });
            if args["labels"].as_array().is_some_and(|l| !l.is_empty()) {
                body["labels"] = args["labels"].clone();
            }
            let issue = api(Method::POST, &format!("/repos/{repo}/issues"), &[], Some(body)).await?;
            Ok(format!(
                "Created issue #{} in {repo}: {}",
                s(&issue, "number"),
                issue.get("html_url").and_then(Value::as_str).unwrap_or("")
            ))
        }
        "github_comment" => {
            let number = args["number"].as_u64().unwrap_or_default();
            let comment = api(
                Method::POST,
                &format!("/repos/{repo}/issues/{number}/comments"),
                &[],
                Some(json!({ "body": args["body"] })),
            )
            .await?;
            Ok(format!(
                "Commented on {repo}#{number}: {}",
                comment.get("html_url").and_then(Value::as_str).unwrap_or("")
            ))
        }
        "github_set_issue_state" => {
            let number = args["number"].as_u64().unwrap_or_default();
            api(
                Method::PATCH,
                &format!("/repos/{repo}/issues/{number}"),
                &[],
                Some(json!({ "state": args["state"] })),
            )
            .await?;
            let verb = if args["state"] == "closed" { "Closed" } else { "Reopened" };
            Ok(format!("{verb} {repo}#{number}."))
        }
        "github_merge_pull" => {
            let number = args["number"].as_u64().unwrap_or_default();
            let result = api(
                Method::PUT,
                &format!("/repos/{repo}/pulls/{number}/merge"),
                &[],
                Some(json!({ "merge_method": args["method"] })),
            )
            .await?;
            Ok(format!(
                "Merged {repo}#{number}{}.",
                result
                    .get("sha")
                    .and_then(Value::as_str)
                    .map(|sha| format!(" ({})", &sha[..sha.len().min(7)]))
                    .unwrap_or_default()
            ))
        }
        "github_create_repo" => {
            let created = api(
                Method::POST,
                "/user/repos",
                &[],
                Some(json!({
                    "name": args["name"],
                    "private": args["private"],
                    "description": args["description"],
                    "auto_init": true,
                })),
            )
            .await?;
            Ok(format!(
                "Created repository {}: {}",
                created.get("full_name").and_then(Value::as_str).unwrap_or(""),
                created.get("html_url").and_then(Value::as_str).unwrap_or("")
            ))
        }
        "github_star_repo" => {
            let star = args["star"].as_bool().unwrap_or(true);
            let method = if star { Method::PUT } else { Method::DELETE };
            api(method, &format!("/user/starred/{repo}"), &[], None).await?;
            Ok(format!("{} {repo}.", if star { "Starred" } else { "Unstarred" }))
        }
        other => Err(format!("Unknown GitHub write action: {other}")),
    }
}

// =============================================================================
// Task tools (add items to Pillar's local task list; no GitHub changes)
// =============================================================================

pub const TASK_TOOLS: &[&str] = &["github_issues_to_tasks", "add_tasks"];
pub const MAX_TASKS_PER_REPLY: usize = 50;
const DEFAULT_IMPORT_LIMIT: u64 = 30;

pub fn is_task_tool(name: &str) -> bool {
    TASK_TOOLS.contains(&name)
}

/// One task to add to Pillar's task list, optionally linked to a GitHub issue/PR.
pub struct TaskSpec {
    pub title: String,
    pub url: Option<String>,
    /// Short chip text, e.g. "pillar#12".
    pub link_label: Option<String>,
}

impl TaskSpec {
    pub fn to_args(&self) -> Value {
        json!({ "title": self.title, "url": self.url, "linkLabel": self.link_label })
    }
}

fn issue_link(repo: &str, number: u64) -> (String, String) {
    let short = repo.split('/').nth(1).unwrap_or(repo);
    (
        format!("https://github.com/{repo}/issues/{number}"),
        format!("{short}#{number}"),
    )
}

pub fn task_tool_definitions() -> Vec<Value> {
    vec![
        tool(
            "github_issues_to_tasks",
            "Pull open GitHub issues into the user's Pillar task list in one step (each task links back to its issue). Omit repo to use issues assigned to the user across all repos.",
            json!({
                "repo": { "type": "string", "description": "owner/name; omit for issues assigned to the user everywhere" },
                "assigned_to_me": { "type": "boolean", "description": "Only issues assigned to the user" },
                "milestone": { "type": "string", "description": "Milestone title or number, e.g. 'M0' (needs repo)" },
                "labels": { "type": "string", "description": "Comma-separated label filter, e.g. 'bug,priority:P1'" },
                "include_pull_requests": { "type": "boolean", "description": "Also import PRs (default false)" },
                "limit": { "type": "integer", "description": "Max issues (default 30, max 50)" }
            }),
            &[],
        ),
        tool(
            "add_tasks",
            "Add tasks to the user's Pillar task list. Link a task to a GitHub issue/PR by giving repo and number.",
            json!({
                "tasks": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": { "type": "string", "description": "Short, actionable task title" },
                            "repo": { "type": "string", "description": "owner/name (optional)" },
                            "number": { "type": "integer", "description": "Issue/PR number (optional)" }
                        },
                        "required": ["title"]
                    }
                }
            }),
            &["tasks"],
        ),
    ]
}

/// Builds the tasks for a task tool call. Returns the tasks plus a short summary
/// for the model.
pub async fn plan_tasks(name: &str, args: &Value) -> Result<(Vec<TaskSpec>, String), String> {
    match name {
        "add_tasks" => {
            let items = args.get("tasks").and_then(Value::as_array).cloned().unwrap_or_default();
            let mut tasks = Vec::new();
            for item in items.iter().take(MAX_TASKS_PER_REPLY) {
                let Some(title) = arg_str(item, "title") else { continue };
                let (url, link_label) = match (arg_repo(item), arg_number(item, "number")) {
                    (Ok(repo), Ok(number)) => {
                        let (url, label) = issue_link(&repo, number);
                        (Some(url), Some(label))
                    }
                    _ => (None, None),
                };
                tasks.push(TaskSpec { title: truncate(&title, 120), url, link_label });
            }
            if tasks.is_empty() {
                return Err("No valid tasks: each task needs a title.".into());
            }
            let summary = tasks.iter().map(|t| t.title.clone()).collect::<Vec<_>>().join("; ");
            Ok((tasks, summary))
        }
        "github_issues_to_tasks" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_IMPORT_LIMIT)
                .clamp(1, MAX_TASKS_PER_REPLY as u64);
            let mut milestone_title: Option<String> = None;
            let include_prs = arg_bool(args, "include_pull_requests", false);
            let mut query = vec![
                ("state", "open".to_string()),
                ("per_page", (limit * 2).min(100).to_string()),
            ];
            if let Some(labels) = arg_str(args, "labels") {
                query.push(("labels", truncate(&labels, 200)));
            }
            let has_repo = args
                .get("repo")
                .and_then(Value::as_str)
                .is_some_and(|r| !r.trim().is_empty());
            let (path, fixed_repo) = if has_repo {
                let repo = arg_repo(args)?;
                if let Some(milestone) = arg_str(args, "milestone") {
                    let (number, title) = resolve_milestone(&repo, &milestone).await?;
                    query.push(("milestone", number.to_string()));
                    milestone_title = Some(title);
                }
                if arg_bool(args, "assigned_to_me", false) {
                    let me = api(Method::GET, "/user", &[], None).await?;
                    if let Some(login) = me.get("login").and_then(Value::as_str) {
                        query.push(("assignee", login.to_string()));
                    }
                }
                (format!("/repos/{repo}/issues"), Some(repo))
            } else {
                // No repo: everything assigned to the user, across all repos.
                query.push(("filter", "assigned".to_string()));
                ("/issues".to_string(), None)
            };
            let issues = api(Method::GET, &path, &query, None).await?;
            let tasks: Vec<TaskSpec> = as_items(&issues)
                .iter()
                .filter(|i| include_prs || i.get("pull_request").is_none())
                .take(limit as usize)
                .filter_map(|i| {
                    let number = i.get("number").and_then(Value::as_u64)?;
                    let repo = fixed_repo.clone().or_else(|| {
                        i.get("repository")
                            .and_then(|r| r.get("full_name"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })?;
                    let title = i.get("title").and_then(Value::as_str)?.trim().to_string();
                    let (url, label) = issue_link(&repo, number);
                    Some(TaskSpec { title: truncate(&title, 120), url: Some(url), link_label: Some(label) })
                })
                .collect();
            let scope = milestone_title.map(|t| format!(" from milestone \"{t}\"")).unwrap_or_default();
            let summary = if tasks.is_empty() {
                format!("No matching open issues found{scope}, so no tasks were added.")
            } else {
                // Keep this short: it is re-sent to the model, and tokens are rate-limited.
                let shown: Vec<String> = tasks
                    .iter()
                    .take(5)
                    .map(|t| format!("{} {}", t.link_label.clone().unwrap_or_default(), t.title))
                    .collect();
                let more = tasks.len().saturating_sub(shown.len());
                format!(
                    "{} task(s){scope}: {}{}",
                    tasks.len(),
                    shown.join("; "),
                    if more > 0 { format!("; and {more} more") } else { String::new() }
                )
            };
            Ok((tasks, truncate(&summary, 1200)))
        }
        other => Err(format!("Unknown task tool: {other}")),
    }
}

/// Cheap keyword check so the GitHub tool schemas (~1.5k tokens) are only sent
/// when the conversation is actually about GitHub.
pub fn is_github_topic(text: &str) -> bool {
    let lower = text.to_lowercase();
    const KEYWORDS: &[&str] = &[
        "github", "git hub", "repo", "repository", "repositories", "issue", "pull request",
        "commit", "merge", "branch", "starred", "gh ",
    ];
    if KEYWORDS.iter().any(|k| lower.contains(k)) {
        return true;
    }
    // Short tokens that need word boundaries: "pr", "prs", "#123".
    lower
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '#')
        .any(|word| matches!(word, "pr" | "prs" | "star") || (word.starts_with('#') && word[1..].parse::<u64>().is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_validation() {
        assert_eq!(arg_repo(&json!({ "repo": "GeePersonal/pillar" })).unwrap(), "GeePersonal/pillar");
        assert_eq!(arg_repo(&json!({ "repo": "https://github.com/a/b.git" })).unwrap(), "a/b");
        for bad in ["a", "a/b/c", "../x", "a/..", "a/b?x=1", "a /b", ""] {
            assert!(arg_repo(&json!({ "repo": bad })).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn file_paths_are_encoded_and_traversal_rejected() {
        assert_eq!(encode_file_path("src/my file.rs").unwrap(), "/src/my%20file.rs");
        assert_eq!(encode_file_path("").unwrap(), "");
        assert!(encode_file_path("../secrets").is_err());
    }

    #[test]
    fn topic_detection() {
        assert!(is_github_topic("what are my open PRs?"));
        assert!(is_github_topic("close #12"));
        assert!(is_github_topic("list my repos"));
        assert!(!is_github_topic("pause the music"));
        assert!(!is_github_topic("set a timer for 25 minutes"));
    }

    #[test]
    fn plan_write_cleans_args() {
        let plan = plan_write(
            "github_set_issue_state",
            &json!({ "repo": "a/b", "number": "#7", "state": "CLOSED", "extra": 1 }),
        )
        .unwrap();
        assert_eq!(plan.args, json!({ "repo": "a/b", "number": 7, "state": "closed" }));
        assert!(plan_write("github_set_issue_state", &json!({ "repo": "a/b", "number": 7, "state": "deleted" })).is_err());
        assert!(plan_write("github_delete_repo", &json!({})).is_err());
        let repo = plan_write("github_create_repo", &json!({ "name": "demo" })).unwrap();
        assert_eq!(repo.args["private"], json!(true));
    }

    #[test]
    fn add_tasks_links_issues() {
        let (tasks, _) = tauri::async_runtime::block_on(plan_tasks(
            "add_tasks",
            &json!({ "tasks": [
                { "title": "Review login PR", "repo": "GeePersonal/pillar", "number": 12 },
                { "title": "Buy milk" },
                { "title": "" }
            ] }),
        ))
        .unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0].url.as_deref(), Some("https://github.com/GeePersonal/pillar/issues/12"));
        assert_eq!(tasks[0].link_label.as_deref(), Some("pillar#12"));
        assert!(tasks[1].url.is_none());
    }

    /// Hits the real GitHub API (read-only). Run with: cargo test -- --ignored live_
    #[test]
    #[ignore]
    fn live_read_tools() {
        tauri::async_runtime::block_on(async {
            let me = run_read_tool("github_me", &json!({})).await.unwrap();
            println!("me: {me}");
            let repos = run_read_tool("github_list_repos", &json!({ "limit": 3 })).await.unwrap();
            println!("repos: {repos}");
            let first: Value = serde_json::from_str(&repos).unwrap();
            let repo = first[0]["repo"].as_str().unwrap().to_string();
            let issues = run_read_tool("github_list_issues", &json!({ "repo": repo, "limit": 3 })).await.unwrap();
            println!("issues: {issues}");
            let root = run_read_tool("github_read_file", &json!({ "repo": repo })).await.unwrap();
            println!("root: {}", truncate(&root, 300));
            let (tasks, summary) = plan_tasks("github_issues_to_tasks", &json!({ "repo": repo, "limit": 3 })).await.unwrap();
            println!("tasks: {} {}", tasks.len(), truncate(&summary, 300));
            println!("task0: {}", tasks[0].to_args());
            let mut bare = json!({ "repo": "Storemart-Backend", "milestone": "M0" });
            normalize_repo_args(&mut bare).await;
            println!("normalized: {bare}");
            let (m0, summary) = plan_tasks("github_issues_to_tasks", &bare).await.unwrap();
            println!("m0: {} | {}", m0.len(), summary);
            let m1 = resolve_milestone("GeePersonal/Storemart-Backend", "M1").await.unwrap();
            println!("m1: {m1:?}");
        });
    }
}
