//! GitHubが本人に示す取り込み文を使い、特定できたAIの共同作者行だけを外す。
//! 参照: T3 Code 64fe9a63 / packages/source-control-core/src/server/mergeMessage.ts
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use super::*;

const MESSAGE: &str = r#"query UnicrewMergeMessage($owner:String!,$name:String!,$number:Int!,$method:PullRequestMergeMethod!){
  viewer{login}
  repository(owner:$owner,name:$name){id nameWithOwner pullRequest(number:$number){
    id headRefOid baseRefOid isMergeQueueEnabled viewerMergeBodyText(mergeType:$method)
  }}
}"#;

// 本人の署名を残すため、表示名とアドレスがどちらも該当するときだけ扱う。
fn agent(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let Some(attribution) = lower.strip_prefix("co-authored-by:") else {
        return false;
    };
    let Some((name, address)) = attribution
        .trim()
        .strip_suffix('>')
        .and_then(|s| s.rsplit_once('<'))
    else {
        return false;
    };
    let name = name.trim();
    match address {
        "claude@anthropic.com" | "noreply@anthropic.com" => {
            matches!(name, "claude" | "claude code")
                || ["claude opus ", "claude sonnet ", "claude haiku "]
                    .iter()
                    .any(|prefix| {
                        name.strip_prefix(prefix).is_some_and(|v| {
                            !v.is_empty()
                                && v.len() <= 10
                                && v.starts_with(|c: char| c.is_ascii_digit())
                                && v.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                        })
                    })
        }
        "noreply@openai.com" | "codex@openai.com" => {
            matches!(name, "codex" | "openai codex" | "chatgpt")
        }
        "cursoragent@cursor.com" => matches!(name, "cursor" | "cursor agent" | "cursoragent"),
        _ if matches!(name, "copilot" | "github copilot") => {
            matches!(address, "copilot@github.com" | "noreply@github.com")
                || address
                    .strip_suffix("+copilot@users.noreply.github.com")
                    .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
        }
        _ => false,
    }
}

fn without_agents(body: &str) -> Result<(String, Vec<&str>), String> {
    if body.len() > 32_000 || body.contains('\0') {
        return Err(INVALID.into());
    }
    let mut kept = String::new();
    let mut removed = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for part in body.split_inclusive('\n') {
        let line = part.trim_end_matches('\n');
        let line = line.strip_suffix('\r').unwrap_or(line);
        let left = line.trim_start_matches(' ');
        let marker = left
            .chars()
            .next()
            .filter(|&v| v == '~' || v == char::from(96));
        if line.len() - left.len() <= 3 {
            if let Some(ch) = marker {
                let n = left.chars().take_while(|&c| c == ch).count();
                if n >= 3 {
                    match fence {
                        None => fence = Some((ch, n)),
                        Some((v, len)) if v == ch && n >= len && left[n..].trim().is_empty() => {
                            fence = None
                        }
                        _ => {}
                    }
                }
            }
        }
        if fence.is_none() && agent(line) && actions::name_ok(line, 180) {
            removed.push(line);
            if removed.len() > 10 {
                return Err(INVALID.into());
            }
        } else {
            kept.push_str(part);
        }
    }
    Ok((kept, removed))
}

pub(super) fn include(
    plan: &mut Plan,
    topic: &Topic,
    data: &Value,
    english: bool,
) -> Result<(), String> {
    let (viewer, _) = validate_repo(data, &plan.repo)?;
    let pr = &data["repository"]["pullRequest"];
    let s = &topic.subject;
    if viewer != topic.viewer
        || pr["id"] != s.id
        || pr["isMergeQueueEnabled"] != false
        || pr["headRefOid"].as_str() != s.head_ref_oid.as_deref()
        || pr["baseRefOid"].as_str() != s.base_ref_oid.as_deref()
    {
        return Err(CHANGED.into());
    }
    let original = pr["viewerMergeBodyText"].as_str().ok_or(FORMAT)?;
    let (body, removed) = without_agents(original)?;
    // 同じ編集後の文でも、元の文か除外した行が変わった場合は承認し直す。
    plan.revision
        .push_str(&format!("{:x}", Sha256::digest(original.as_bytes())));
    if removed.is_empty() {
        plan.message.push_str(if english {
            "\nNo matching AI co-author lines."
        } else {
            "\n外すAIの共同作者行はありません。"
        });
    } else {
        plan.input["commitBody"] = json!(body);
        plan.message.push_str(if english {
            "\nRemove only these co-author lines from the merge message.\n"
        } else {
            "\n取り込み文から次の共同作者行だけを外します。\n"
        });
        plan.message.push_str(&removed.join("\n"));
    }
    Ok(())
}

pub(super) async fn prepare(
    plan: &mut Plan,
    source: &Source,
    topic: &Topic,
    method: &Method,
    english: bool,
) -> Result<(), String> {
    if !matches!(method, Method::Merge | Method::Squash) || !matches!(plan.query, MERGE | AUTO) {
        return Err(INVALID.into());
    }
    let mut vars = source.scope()?;
    vars["number"] = json!(topic.subject.number);
    vars["method"] = json!(method.value());
    let data = graph::limited(&json!({"query":MESSAGE,"variables":vars}), 65536).await?;
    include(plan, topic, &data, english)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_humans_quotes_code_and_original_line_endings() {
        let ai = "Co-authored-by: Claude Opus 4.7 <noreply@anthropic.com>";
        let user = "Co-authored-by: User <noreply@github.com>";
        let human = "Co-authored-by: Other <noreply@anthropic.com>";
        let before =
            format!("title\r\n\r\n~~~md\r\n{ai}\r\n~~~\r\n> {ai}\r\n    {ai}\r\n{human}\r\n{user}");
        let mixed = format!("{before}\r\n{ai}\r\nend");
        let (out, removed) = without_agents(&mixed).unwrap();
        assert_eq!(out, format!("{before}\r\nend"));
        assert_eq!(removed, [ai]);
        assert_eq!(without_agents(&before).unwrap().0, before);
    }

    #[test]
    fn refuses_ambiguous_names_and_stray_credits() {
        for (name, address) in [
            ("Codex", "codex@openai.com"),
            ("GitHub Copilot", "123+copilot@users.noreply.github.com"),
            ("Cursor Agent", "cursoragent@cursor.com"),
            ("claude", "noreply@anthropic.com"),
        ] {
            let line = format!("Co-Authored-By: {name} <{address}>");
            assert_eq!(without_agents(&line).unwrap().0, "");
            for keep in [
                format!("Example {line}"),
                format!("{line} signed"),
                line.replace(address, "person@example.org"),
                line.replace(name, "A person"),
                format!("~~~\n{line}"),
                format!("  {line}"),
            ] {
                assert_eq!(without_agents(&keep).unwrap().0, keep);
            }
        }
        assert!(
            without_agents(&"Co-authored-by: Claude <claude@anthropic.com>\n".repeat(11)).is_err()
        );
    }
}
