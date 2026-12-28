use super::*;
use serde_json::json;

fn choice() -> Choice {
    serde_json::from_value(json!({"location":{"workspace":"sample"},"revision":"known","scriptId":"test","jobId":"f861fd37-23f0-45c2-b4b8-57f9336f54d9"})).unwrap()
}

#[test]
fn approval_is_short_lived_exact_and_single_use() {
    let approved = choice();
    let mut book = Book::default();
    assert!(book.consume("a", &approved).is_err());
    book.allow("a", approved.clone());
    assert!(book.consume("b", &approved).is_err());
    assert!(book.consume("a", &approved).is_ok());
    assert!(book.consume("a", &approved).is_err());
    book.allow("a", approved.clone());
    book.permits[0].created -= APPROVAL_TTL;
    assert!(book.consume("a", &approved).is_err());
    for field in 0..4 {
        book.allow("a", approved.clone());
        let mut changed = approved.clone();
        match field {
            0 => changed.script_id.push('1'),
            1 => changed.revision.push('a'),
            2 => changed.job_id.push('a'),
            _ => changed.location.workspace.push('x'),
        }
        assert!(book.consume("a", &changed).is_err());
        assert!(book.consume("a", &approved).is_err());
    }
}

fn job(folder: &Path, id: &str) -> (Job, oneshot::Receiver<()>) {
    let (stop, receive) = oneshot::channel();
    let status = Status {
        job_id: id.to_owned(),
        script_id: "check".into(),
        revision: "old".into(),
        phase: Phase::Running,
        exit_code: None,
        output: String::new(),
        truncated: false,
    };
    (
        Job {
            folder: folder.to_str().unwrap().into(),
            stop: Some(stop),
            status,
        },
        receive,
    )
}

#[tokio::test(start_paused = true)]
async fn switch_waits_for_the_list_and_checks_the_actual_running_folder() {
    let root = tempfile::tempdir().unwrap();
    let top = root.path().canonicalize().unwrap();
    let child = top.join("child");
    let other = top.join("other");
    std::fs::create_dir(&child).unwrap();
    std::fs::create_dir(&other).unwrap();
    let book = Mutex::new(Book::default());
    let mut guard = book.lock().await;
    let check = check_switch_in(&book, &top);
    tokio::pin!(check);
    // 一覧が読めるまで成功にも失敗にもせず、解放直前に始まった仕事も判定に含める。
    assert!(tokio::time::timeout(std::time::Duration::from_millis(1), &mut check).await.is_err());
    let (task, _receive) = job(&child, "running");
    guard.jobs.push(task);
    drop(guard);
    assert_eq!(check.await.unwrap_err(), BUSY);
    assert!(check_switch_in(&book, &other).await.is_ok());
}

#[test]
fn locked_until_exit_and_never_prune_an_active_job() {
    let temp = tempfile::tempdir().unwrap();
    let top = temp.path().canonicalize().unwrap();
    let sub = top.join("nested");
    let other = top.join("other");
    std::fs::create_dir(&sub).unwrap();
    std::fs::create_dir(&other).unwrap();
    let mut book = Book::default();
    let (task, mut receive) = job(&sub, "first");
    book.jobs.push(task);
    assert!(book.available(&top, "new").is_err());
    assert!(book.available(&other, "new").is_ok());
    assert!(book.available(&other, "first").is_err());
    book.find("first").unwrap().request_stop();
    assert!(receive.try_recv().is_ok());
    assert!(book.available(&sub, "new").is_err());
    for n in 0..70 {
        let (mut finished, _) = job(&other, &n.to_string());
        finished.complete(Err(std::io::Error::other("確認不可")));
        assert_eq!(finished.status.phase, Phase::Unknown);
        book.jobs.push(finished);
    }
    book.prune();
    assert_eq!(book.jobs.len(), 64);
    let first = book.find("first").unwrap();
    first.complete(Ok(Outcome {
        phase: Phase::Succeeded,
        code: Some(0),
        output: String::new(),
        truncated: false,
    }));
    assert_eq!(first.status.phase, Phase::Stopped);
    assert!(book.available(&top, "new").is_ok());
}

async fn run(dir: &Path, command: &str) -> Outcome {
    let (_hold, receive) = oneshot::channel();
    let task = Task::launch(dir, command).unwrap();
    // 混んだ機械では、node の最初の起動だけで10秒を超える
    tokio::time::timeout(Duration::from_secs(60), task.finish(receive))
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn reads_both_pipes_and_preserves_exit_code() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("sample dir");
    std::fs::create_dir(&dir).unwrap();
    let out = run(
        &dir,
        r#"node -e "console.log('okay');console.error('bad');process.exitCode=7""#,
    )
    .await;
    assert_eq!(out.phase, Phase::Failed);
    assert_eq!(out.code, Some(7));
    assert_eq!(out.output.trim(), "okay\n\nbad");
    let out=run(&dir,r#"node -e "console.log('read'+String.fromCharCode(8203)+'able'+'x'.repeat(160000));console.error('end')""#).await;
    assert_eq!(out.phase, Phase::Succeeded);
    assert_eq!(out.code, Some(0));
    assert!(
        out.truncated
            && out.output.starts_with("readable")
            && out.output.len() < 8300
            && out.output.contains("end")
    );
}

#[tokio::test]
async fn stopping_a_script_leaves_another_one_running() {
    let temp = tempfile::tempdir().unwrap();
    let a = Task::launch(temp.path(), r#"node -e "setTimeout(()=>{}, 300000)""#).unwrap();
    let b = Task::launch(
        temp.path(),
        r#"node -e "setTimeout(()=>console.log('done'), 550)""#,
    )
    .unwrap();
    let (stop, receive) = oneshot::channel();
    let (_hold, other) = oneshot::channel();
    tokio::time::sleep(Duration::from_millis(190)).await;
    stop.send(()).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::join!(a.finish(receive), b.finish(other))
    })
    .await
    .unwrap();
    assert_eq!(result.0.unwrap().phase, Phase::Stopped);
    let b = result.1.unwrap();
    assert_eq!(b.phase, Phase::Succeeded);
    assert_eq!(b.output.trim(), "done");
}

#[tokio::test]
async fn current_directory_matches_review_even_with_spaces() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("work folder");
    std::fs::create_dir(&dir).unwrap();
    let canonical = dir.canonicalize().unwrap();
    std::fs::write(dir.join("unicrew-action-cwd.txt"), "right-place").unwrap();
    let output = run(
        &canonical,
        r#"node -e "console.log(require('fs').readFileSync('unicrew-action-cwd.txt','utf8'))""#,
    )
    .await;
    assert_eq!(output.phase, Phase::Succeeded);
    assert_eq!(output.output.trim(), "right-place");
}
