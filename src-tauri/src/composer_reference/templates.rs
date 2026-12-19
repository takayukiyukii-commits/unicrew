//! 雛形の指定と、既に一覧にあるスキルを照合する。返事に書かれた場所を直接開かない。
use super::{names_for, Path, INVALID};

fn matches(workspace: &Path, home: &Path, skill: &str, directory: &str) -> Result<bool, String> {
    if !workspace.is_absolute()
        || !skill.starts_with("artifact-template-")
        || !crate::tool_switches::valid_skill(skill)
        || directory.len() > 4096
        || !Path::new(directory).is_absolute()
        || directory.chars().any(char::is_control)
    {
        return Ok(false);
    }
    let list = names_for(workspace, Some(home), "", "codex")?;
    if list.truncated {
        return Ok(false);
    }
    let mut rows = list
        .entries
        .into_iter()
        .filter(|e| e.name.eq_ignore_ascii_case(skill));
    let Some(row) = rows.next() else {
        return Ok(false);
    };
    if row.name != skill || rows.next().is_some() || row.user_invocable != Some(true) {
        return Ok(false);
    }
    let Some(path) = row.skill_folder else {
        return Ok(false);
    };
    let Some(actual) = path.to_str() else {
        return Ok(false);
    };
    #[cfg(windows)]
    {
        let plain = actual.strip_prefix(r"\\?\").unwrap_or(actual);
        Ok(plain
            .replace('\\', "/")
            .eq_ignore_ascii_case(&directory.replace('\\', "/")))
    }
    #[cfg(not(windows))]
    {
        Ok(actual == directory)
    }
}

#[tauri::command]
pub(crate) async fn artifact_skill_matches(
    workspace: String,
    skill: String,
    directory: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        matches(
            Path::new(&workspace),
            &crate::home_dir()?,
            &skill,
            &directory,
        )
    })
    .await
    .map_err(|_| INVALID.to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn only_one_visible_registered_skill_at_the_same_location() {
        let temp = tempfile::tempdir().unwrap();
        // 一覧は本物の場所（長い名前）を返す。CI の一時フォルダは短い名前（RUNNER~1）のことがあるので、先に本物の場所へそろえる。
        let real = temp.path().canonicalize().unwrap();
        let real = real.to_str().unwrap();
        let base = std::path::PathBuf::from(real.strip_prefix(r"\\?\").unwrap_or(real));
        let home = base.join("home");
        let project = base.join("project");
        let name = "artifact-template-weekly";
        let path = home.join(".codex/skills/plan");
        fs::create_dir_all(&path).unwrap();
        fs::create_dir(&project).unwrap();
        let publish = |dir: &Path, invocable: bool| {
            fs::write(
                dir.join("SKILL.md"),
                format!("---\nname: {name}\nuser-invocable: {invocable}\n---\nprivate-test"),
            )
            .unwrap();
        };
        let check = |s: &Path| matches(&project, &home, name, s.to_str().unwrap()).unwrap();
        publish(&path, true);
        assert!(check(&path));
        let list = names_for(&project, Some(&home), "", "codex").unwrap();
        let text = serde_json::to_string(&list).unwrap();
        assert!(!text.contains("private-test") && !text.contains("plan") && !text.contains("home"));
        assert!(!check(&temp.path().join("other")));
        assert!(!check(&path.join("../plan")));
        assert!(!matches(&project, &home, "weekly", path.to_str().unwrap()).unwrap());
        publish(&path, false);
        assert!(!check(&path));
        publish(&path, true);
        let other = project.join(".agents/skills/plan");
        fs::create_dir_all(&other).unwrap();
        publish(&other, true);
        assert!(!check(&path));
        assert!(!check(&other));
    }
}
