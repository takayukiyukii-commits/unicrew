//! 「前のチャット」の作業場（worktree）と「ここに戻す」。
//!
//! 0.9.3 までに作られた作業場と記録を、そのまま使い続けられるようにする。
//! 置き場所・ブランチ名・参照の形（`refs/unicrew/checkpoints/<会話>/<連番>`）は変えない。
//! 新しい会話の記録（`.../<会話>/scope-…/<連番>`）は同じ場所の下にあるので、混ぜて数えない。
use crate::{
    branch_switch, classify_git_error, git_out, git_out_env, git_path, git_raw, git_stdin_env,
    is_hex_oid, list_checkpoints, parse_name_status_z, restore_path_allowed, sanitize_id,
    short_hash, snapshot_tree_in, temp_index_in, thread_key, working_in, worktrees_root, AgentState,
    Checkpoint, RestoreResult, CHECKPOINT_MAX,
};
use crate::ui_lang::tr;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Serialize)]
pub(super) struct Place {
    path: String,
    branch: String,
    toplevel: String,
}

fn reference(thread_id: &str) -> Result<String, String> {
    let key = thread_key(thread_id);
    if key.is_empty() {
        return Err(tr("スレッドIDが不正です", "Invalid thread ID"));
    }
    Ok(format!("refs/unicrew/checkpoints/{key}/"))
}

/// この会話の直下の記録だけを、古い順に返す。
async fn records(top: &Path, prefix: &str) -> Vec<(u32, String, String)> {
    // `for-each-ref` は下の階層も返す。直下かどうかは参照名で見分ける。
    let names = git_out(top, &["for-each-ref", "--format=%(refname)", prefix])
        .await
        .unwrap_or_default();
    let direct: std::collections::HashSet<u32> = names
        .lines()
        .filter_map(|name| name.trim().strip_prefix(prefix)?.parse().ok())
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut list = Vec::new();
    for (seq, oid, tree) in list_checkpoints(top, prefix).await {
        if !direct.contains(&seq) || seen.contains(&seq) {
            continue;
        }
        // 下の階層に同じ番号があると、どちらの行か決められない。直下の参照に問い直す。
        if git_out(top, &["rev-parse", "--verify", "--quiet", &format!("{prefix}{seq}")]).await.as_deref() == Ok(oid.as_str()) {
            seen.insert(seq);
            list.push((seq, oid, tree));
        }
    }
    list
}

async fn toplevel(ws: &Path) -> Result<PathBuf, String> {
    git_path(ws, "--show-toplevel").await.map(PathBuf::from).map_err(classify_git_error)
}

/// AI ごとの作業場を用意する。前に作った場所があればそのまま使う。
#[tauri::command]
pub(super) async fn classic_worktree_prepare(
    app: AppHandle,
    workspace: String,
    thread_id: String,
    slot_id: String,
) -> Result<Place, String> {
    prepare(&worktrees_root(&app)?, &workspace, &thread_id, &slot_id).await
}

async fn prepare(root: &Path, workspace: &str, thread_id: &str, slot_id: &str) -> Result<Place, String> {
    let top = git_path(Path::new(workspace), "--show-toplevel")
        .await
        .map_err(|_| tr("このフォルダは git 管理外です（git init すると AI ごとの作業場を分けられます）", "This folder isn't under git (run git init to give each AI its own workspace)"))?;
    git_out(Path::new(workspace), &["rev-parse", "--verify", "--quiet", "HEAD"])
        .await
        .map_err(|_| tr("まだコミットが1つもありません（最初のコミットを作ると作業場を分けられます）", "There are no commits yet (make a first commit to give each AI its own workspace)"))?;
    let key = thread_key(thread_id);
    let slot = sanitize_id(slot_id, 16);
    if key.is_empty() || slot.is_empty() {
        return Err(tr("スレッド/スロットIDが不正です", "Invalid thread or slot ID"));
    }
    let branch = format!("unicrew/{key}/{slot}");
    let base = root.join(short_hash(&top)).join(&key);
    tokio::fs::create_dir_all(&base).await.map_err(|e| e.to_string())?;
    let path = base.join(&slot);
    let path_s = path.to_string_lossy().to_string();
    let place = Place { path: path_s.clone(), branch: branch.clone(), toplevel: top.clone() };
    if path.join(".git").exists()
        && git_out(&path, &["rev-parse", "--is-inside-work-tree"]).await.is_ok()
    {
        return Ok(place);
    }
    let top = Path::new(&top);
    if path.exists() {
        // git から見えなくなったフォルダにも、AI の成果が残っていることがある。消さずに名前を変えて残す。
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        if tokio::fs::remove_dir(&path).await.is_err() {
            tokio::fs::rename(&path, base.join(format!("{slot}-old-{stamp}")))
                .await
                .map_err(|e| crate::trf!("前の作業場を片付けられませんでした: {e}", "Couldn't set the old workspace aside: {e}"))?;
        }
    }
    let _ = git_out(top, &["worktree", "prune"]).await;
    // 前の作業のブランチが残っていれば、そこから続ける（`-B` で HEAD に戻すと AI のコミットを見失う）。
    let kept = git_out(top, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).await.is_ok();
    let args: Vec<&str> = if kept {
        vec!["worktree", "add", &path_s, &branch]
    } else {
        vec!["worktree", "add", "-b", &branch, &path_s, "HEAD"]
    };
    git_out(top, &args).await.map_err(|e| crate::trf!("worktree を作れませんでした: {e}", "Couldn't create the workspace: {e}"))?;
    Ok(place)
}

async fn write(top: &Path, prefix: &str, tree: &str, message: &str) -> Result<Checkpoint, String> {
    let existing = records(top, prefix).await;
    if let Some((seq, oid, last)) = existing.last() {
        if last == tree {
            return Ok(Checkpoint {
                oid: oid.clone(),
                tree: tree.to_string(),
                seq: *seq,
                refname: format!("{prefix}{seq}"),
                reused: true,
            });
        }
    }
    // コミットが1つも無いリポジトリでも記録できる（親を付けない）。
    let head = git_out(top, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.ok();
    let mut args = vec![
        "-c", "user.name=UNICREW", "-c", "user.email=unicrew@localhost",
        "commit-tree", tree, "-m", message,
    ];
    if let Some(h) = head.as_deref() {
        args.extend(["-p", h]);
    }
    let oid = git_out(top, &args).await?;
    // 複数の AI が同時に記録する。旧値に「まだ無い」を渡し、取られていたら次の番号でやり直す。
    let zero = "0".repeat(oid.len());
    let mut seq = existing.last().map_or(1, |x| x.0 + 1);
    let mut attempt = 0;
    while let Err(e) = git_out(top, &["update-ref", &format!("{prefix}{seq}"), &oid, &zero]).await {
        attempt += 1;
        if attempt > 25 {
            return Err(crate::trf!("チェックポイントの記録に失敗しました: {e}", "Couldn't save the restore point: {e}"));
        }
        let next = records(top, prefix).await.last().map_or(seq + 1, |x| x.0 + 1);
        seq = next.max(seq + 1);
    }
    let all = records(top, prefix).await;
    for (old, _, _) in all.iter().take(all.len().saturating_sub(CHECKPOINT_MAX)) {
        let _ = git_out(top, &["update-ref", "-d", &format!("{prefix}{old}")]).await;
    }
    Ok(Checkpoint { oid, tree: tree.to_string(), seq, refname: format!("{prefix}{seq}"), reused: false })
}

async fn now(tmp: &Path, ws: &Path) -> Result<String, String> {
    let (tree, index) = snapshot_tree_in(temp_index_in(tmp)?, ws).await?;
    let _ = tokio::fs::remove_file(&index).await;
    Ok(tree)
}

fn temporary(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("tmp"))
}

/// 送る前の作業フォルダを記録する。
#[tauri::command]
pub(super) async fn classic_checkpoint_create(
    app: AppHandle,
    workspace: String,
    thread_id: String,
) -> Result<Checkpoint, String> {
    create(&temporary(&app)?, Path::new(&workspace), &thread_id).await
}

async fn create(tmp: &Path, ws: &Path, thread_id: &str) -> Result<Checkpoint, String> {
    let top = toplevel(ws).await?;
    let prefix = reference(thread_id)?;
    let tree = now(tmp, ws).await?;
    write(&top, &prefix, &tree, &format!("UNICREW checkpoint {}", thread_key(thread_id))).await
}

/// 記録した時点にファイルだけ戻す。HEAD・index・ブランチ・会話は動かさない。
#[tauri::command]
pub(super) async fn classic_checkpoint_restore(
    app: AppHandle,
    state: State<'_, AgentState>,
    workspace: String,
    thread_id: String,
    oid: String,
) -> Result<RestoreResult, String> {
    let ws = Path::new(&workspace);
    let _write = branch_switch::WRITE.lock().await;
    if working_in(&*state.sessions.lock().await, ws) {
        return Err(tr(
            "このフォルダで AI が作業中です。終わってから戻してください",
            "An AI is working in this folder. Wait until it finishes, then try again.",
        ));
    }
    restore(&temporary(&app)?, ws, &thread_id, &oid).await
}

async fn restore(tmp: &Path, ws: &Path, thread_id: &str, oid: &str) -> Result<RestoreResult, String> {
    if !is_hex_oid(oid) {
        return Err(tr("記録の識別子が不正です", "Invalid restore point"));
    }
    let top = toplevel(ws).await?;
    let reference = reference(thread_id)?;
    // この会話で記録したもの以外には戻さない。
    if !records(&top, &reference).await.iter().any(|(_, id, _)| id == oid) {
        return Err(tr("この時点の記録が見つかりません（上限を超えて消えたか、別のスレッドの記録です）", "This restore point wasn't found (it was removed past the limit, or belongs to another chat)"));
    }
    let target = git_out(&top, &["rev-parse", &format!("{oid}^{{tree}}")]).await?;
    let current = now(tmp, ws).await?;
    let safety = write(&top, &reference, &current, "UNICREW: 巻き戻し前の状態").await?;
    if current == target {
        return Ok(RestoreResult { restored: 0, deleted: 0, safety_oid: safety.oid });
    }
    let raw = git_raw(&top, &["diff-tree", "-r", "--name-status", "-z", "--no-renames", &target, &current]).await?;
    // 作業フォルダの外は触らない。記録のあとに外側でコミットが進んでいても巻き戻さない。
    let mut inside = git_path(ws, "--show-prefix").await?.replace('\\', "/");
    if !inside.is_empty() && !inside.ends_with('/') {
        inside.push('/');
    }
    let (mut remove, mut checkout) = (Vec::new(), Vec::new());
    for (path, status) in parse_name_status_z(&raw) {
        if restore_path_allowed(&path, &inside) {
            if status == "A" { remove.push(path) } else { checkout.push(path) }
        }
    }
    remove.sort();
    checkout.sort();
    if !checkout.is_empty() {
        let index = temp_index_in(tmp)?;
        let index_s = index.to_string_lossy().to_string();
        let envs = [("GIT_INDEX_FILE", index_s.as_str())];
        let input: Vec<u8> = checkout.iter().flat_map(|p| p.bytes().chain([0])).collect();
        let result = async {
            git_out_env(&top, &["read-tree", &target], &envs).await?;
            git_stdin_env(&top, &["checkout-index", "-f", "-z", "--stdin"], &envs, &input).await
        }
        .await;
        let _ = tokio::fs::remove_file(&index).await;
        result?;
    }
    let mut deleted = 0;
    for path in &remove {
        let full = top.join(path);
        if tokio::fs::remove_file(&full).await.is_err() {
            continue;
        }
        deleted += 1;
        let mut dir = full.parent();
        while let Some(d) = dir {
            if d == ws || d == top || !d.starts_with(&top) || std::fs::remove_dir(d).is_err() {
                break;
            }
            dir = d.parent();
        }
    }
    Ok(RestoreResult { restored: checkout.len(), deleted, safety_oid: safety.oid })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "unicrew-classic-{name}-{}-{:?}", std::process::id(), std::thread::current().id()
            ).replace(['(', ')'], ""));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(path.join("repo")).unwrap();
            Self(path)
        }
        fn repo(&self) -> PathBuf { self.0.join("repo") }
        fn tmp(&self) -> PathBuf { self.0.join("tmp") }
    }
    impl Drop for Dir {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    async fn git(dir: &Path, args: &[&str]) -> String {
        let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "core.autocrlf=false"];
        all.extend(args);
        git_out(dir, &all).await.unwrap()
    }

    async fn repo(name: &str, commit: bool) -> Dir {
        let dir = Dir::new(name);
        git(&dir.repo(), &["init", "-q"]).await;
        git(&dir.repo(), &["config", "core.autocrlf", "false"]).await;
        if commit {
            fs::write(dir.repo().join("a.txt"), "1").unwrap();
            git(&dir.repo(), &["add", "a.txt"]).await;
            git(&dir.repo(), &["commit", "-qm", "first"]).await;
        }
        dir
    }

    #[tokio::test]
    async fn 変えたファイルを戻し_増えたファイルを消す() {
        let dir = repo("restore", true).await;
        let (ws, tmp) = (dir.repo(), dir.tmp());
        let point = create(&tmp, &ws, "thread").await.unwrap();
        fs::write(ws.join("a.txt"), "2").unwrap();
        fs::create_dir_all(ws.join("sub")).unwrap();
        fs::write(ws.join("sub/new.txt"), "x").unwrap();
        let done = restore(&tmp, &ws, "thread", &point.oid).await.unwrap();
        assert_eq!((done.restored, done.deleted), (1, 1));
        assert_eq!(fs::read_to_string(ws.join("a.txt")).unwrap(), "1");
        assert!(!ws.join("sub").exists());
        // 戻す前の状態へも戻れる
        restore(&tmp, &ws, "thread", &done.safety_oid).await.unwrap();
        assert_eq!(fs::read_to_string(ws.join("a.txt")).unwrap(), "2");
        assert!(ws.join("sub/new.txt").exists());
    }

    #[tokio::test]
    async fn コミットが無いフォルダでも記録して戻せる() {
        let dir = repo("nohead", false).await;
        let (ws, tmp) = (dir.repo(), dir.tmp());
        fs::write(ws.join("a.txt"), "1").unwrap();
        let point = create(&tmp, &ws, "thread").await.unwrap();
        fs::write(ws.join("a.txt"), "2").unwrap();
        restore(&tmp, &ws, "thread", &point.oid).await.unwrap();
        assert_eq!(fs::read_to_string(ws.join("a.txt")).unwrap(), "1");
    }

    #[tokio::test]
    async fn 新しい会話の記録と混ぜない() {
        let dir = repo("mixed", true).await;
        let (ws, tmp) = (dir.repo(), dir.tmp());
        let first = create(&tmp, &ws, "thread").await.unwrap();
        // 同じ会話IDの下に、新しい会話の形の記録がある（番号も重なる）
        fs::write(ws.join("a.txt"), "other").unwrap();
        let tree = now(&tmp, &ws).await.unwrap();
        let other = git(&ws, &["commit-tree", &tree, "-m", "other"]).await;
        for seq in [1, 40] {
            git(&ws, &["update-ref", &format!("refs/unicrew/checkpoints/thread/scope-x/{seq}"), &other]).await;
        }
        assert!(restore(&tmp, &ws, "thread", &other).await.unwrap_err().contains("見つかりません"));
        let next = create(&tmp, &ws, "thread").await.unwrap();
        assert_eq!((first.seq, next.seq, next.reused), (1, 2, false));
        assert!(restore(&tmp, &ws, "other-thread", &first.oid).await.is_err());
    }

    #[tokio::test]
    async fn 作業フォルダの外は戻さない() {
        let dir = repo("outside", true).await;
        let (top, tmp) = (dir.repo(), dir.tmp());
        let ws = top.join("docs");
        fs::create_dir_all(&ws).unwrap();
        fs::write(ws.join("b.md"), "1").unwrap();
        let point = create(&tmp, &ws, "thread").await.unwrap();
        fs::write(top.join("a.txt"), "commit").unwrap();
        git(&top, &["commit", "-qam", "outside"]).await;
        fs::write(ws.join("b.md"), "2").unwrap();
        restore(&tmp, &ws, "thread", &point.oid).await.unwrap();
        assert_eq!(fs::read_to_string(top.join("a.txt")).unwrap(), "commit");
        assert_eq!(fs::read_to_string(ws.join("b.md")).unwrap(), "1");
    }

    #[tokio::test]
    async fn 同時に記録しても番号を奪い合わない() {
        let dir = repo("race", true).await;
        let (ws, tmp) = (dir.repo(), dir.tmp());
        let mut trees = Vec::new();
        for n in 0..6 {
            fs::write(ws.join("a.txt"), format!("race{n}")).unwrap();
            trees.push(now(&tmp, &ws).await.unwrap());
        }
        let prefix = reference("thread").unwrap();
        let mut jobs = tokio::task::JoinSet::new();
        for tree in trees {
            let (ws, prefix) = (ws.clone(), prefix.clone());
            jobs.spawn(async move { write(&ws, &prefix, &tree, "race").await.unwrap().oid });
        }
        let ids = jobs.join_all().await;
        let kept = records(&ws, &prefix).await;
        assert!(ids.iter().all(|id| kept.iter().any(|(_, k, _)| k == id)), "{ids:?} {kept:?}");
    }

    #[tokio::test]
    async fn 前の作業場をそのまま使い_壊れていても中身とコミットを残す() {
        let dir = repo("place", true).await;
        let root = dir.0.join("places");
        let ws = dir.repo().to_string_lossy().to_string();
        let first = prepare(&root, &ws, "thread", "slot").await.unwrap();
        let place = PathBuf::from(&first.path);
        fs::write(place.join("work.txt"), "ai").unwrap();
        git(&place, &["add", "work.txt"]).await;
        git(&place, &["commit", "-qm", "ai"]).await;
        let commit = git(&place, &["rev-parse", "HEAD"]).await;
        fs::write(place.join("unsaved.txt"), "draft").unwrap();
        let again = prepare(&root, &ws, "thread", "slot").await.unwrap();
        assert_eq!((&again.path, &again.branch), (&first.path, &first.branch));
        assert!(place.join("unsaved.txt").exists());
        // git とのつながりが切れたフォルダ
        fs::remove_file(place.join(".git")).unwrap();
        prepare(&root, &ws, "thread", "slot").await.unwrap();
        assert_eq!(git(&place, &["rev-parse", "HEAD"]).await, commit);
        let old = fs::read_dir(place.parent().unwrap()).unwrap()
            .filter_map(Result::ok)
            .find(|e| e.file_name().to_string_lossy().starts_with("slot-old-"))
            .expect("前の中身を残す");
        assert_eq!(fs::read_to_string(old.path().join("unsaved.txt")).unwrap(), "draft");
    }
}
