//! npm 版では起動用の cmd.exe、Node、Codex 本体が別々に動く。
//! 一つの依頼だけを無名のジョブに入れてから実行する。途中で作った子も同じジョブに入る。
use std::{
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
};
use tokio::process::{Child, Command};
use windows_sys::Win32::{
    Foundation::{ERROR_MORE_DATA, INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, Thread32First, Thread32Next,
            PROCESSENTRY32W, TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32,
        },
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
            JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
            JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
            TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
            JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
        },
        Threading::{
            GetProcessIdOfThread, OpenProcess, OpenThread, ResumeThread, TerminateProcess, WaitForSingleObject,
            CREATE_NO_WINDOW, CREATE_SUSPENDED, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
        },
    },
    UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible},
};

pub(crate) struct Group {
    job: OwnedHandle,
    /// 止める指示を出した物。ジョブの数は指示を出した時点で減り、終わったことの証拠にならない。
    ending: Mutex<Vec<OwnedHandle>>,
    /// 利用者の窓を残して止めた。
    spared: AtomicBool,
}

/// 画面に見えている窓を持つ物と、その子。AI が開いた Excel やブラウザーは、もう利用者の物。
fn windowed(members: &[(u32, OwnedHandle)]) -> Vec<u32> {
    unsafe extern "system" fn note(window: windows_sys::Win32::Foundation::HWND, seen: isize) -> i32 {
        let mut pid = 0;
        if unsafe { IsWindowVisible(window) } != 0 && unsafe { GetWindowThreadProcessId(window, &mut pid) } != 0 {
            unsafe { &mut *(seen as *mut Vec<u32>) }.push(pid);
        }
        1
    }
    let mut seen: Vec<u32> = Vec::new();
    unsafe { EnumWindows(Some(note), &mut seen as *mut Vec<u32> as isize) };
    let ours = |pid: u32| members.iter().any(|(member, _)| *member == pid);
    let mut kept: Vec<u32> = seen.into_iter().filter(|&pid| ours(pid)).collect();
    if kept.is_empty() {
        return kept;
    }
    let family = parents();
    let mut next = 0;
    while next < kept.len() {
        let parent = kept[next];
        for &(pid, _) in family.iter().filter(|(_, above)| *above == parent) {
            if ours(pid) && !kept.contains(&pid) {
                kept.push(pid);
            }
        }
        next += 1;
    }
    kept
}

/// いま動いている物の番号と、その親の番号。
fn parents() -> Vec<(u32, u32)> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Vec::new();
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut info = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    let mut out = Vec::new();
    let mut more = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut info) };
    while more != 0 {
        out.push((info.th32ProcessID, info.th32ParentProcessID));
        more = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut info) };
    }
    out
}

impl Group {
    pub(in crate::providers) fn launch(cmd: &mut Command) -> io::Result<(Child, Self)> {
        Self::launch_with_limits(cmd, 0)
    }

    /// 会話の間ずっと動く AI と、非対話のプロジェクト処理。アプリ終了時も、この処理が起動したものだけを止める。
    pub(crate) fn task(cmd: &mut Command) -> io::Result<(Child, Self)> {
        Self::launch_with_limits(cmd, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
    }

    /// 起動した物だけを止める。ログインの CLI が開いたブラウザーは利用者の物なので、一緒に閉じない。
    pub(crate) fn alone(cmd: &mut Command) -> io::Result<(Child, Self)> {
        Self::launch_with_limits(
            cmd,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
        )
    }

    fn launch_with_limits(cmd: &mut Command, flags: u32) -> io::Result<(Child, Self)> {
        // 名前なし・継承なし。ほかのウィンドウのジョブを開くことはない。
        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let group = Self {
            job: unsafe { OwnedHandle::from_raw_handle(job) },
            ending: Mutex::default(),
            spared: AtomicBool::new(false),
        };
        if flags != 0 {
            group.limit(flags)?;
        }
        let mut child = cmd
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        if let Err(error) = group.start(&child) {
            // 管理できない状態では依頼文を渡さない。停止中の子も置き去りにしない。
            if let Err(stop) = child.start_kill() {
                return Err(io::Error::other(format!("{error} / {stop}")));
            }
            return Err(error);
        }
        Ok((child, group))
    }

    fn limit(&self, flags: u32) -> io::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = flags;
        if unsafe {
            SetInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn start(&self, child: &Child) -> io::Result<()> {
        let process = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("起動先がありません"))?;
        let pid = child
            .id()
            .ok_or_else(|| io::Error::other("起動先が終了しています"))?;
        // ハンドルは child と self の所有。どちらも呼び出し中は閉じない。
        if unsafe { AssignProcessToJobObject(self.job.as_raw_handle(), process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // tokio は主スレッドのハンドルを公開しない。まだ起動していない子の
        // ただ一つのスレッドを探し、開いてからもう一度所属先を確かめる。
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut info = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut more = unsafe { Thread32First(snapshot.as_raw_handle(), &mut info) };
        let mut id = None;
        while more != 0 {
            if info.th32OwnerProcessID == pid && id.replace(info.th32ThreadID).is_some() {
                return Err(io::Error::other("開始するスレッドを確定できません"));
            }
            info.dwSize = size_of::<THREADENTRY32>() as u32;
            more = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut info) };
        }
        let id = id.ok_or_else(|| io::Error::other("開始するスレッドがありません"))?;
        let thread = unsafe {
            OpenThread(
                THREAD_QUERY_LIMITED_INFORMATION | THREAD_SUSPEND_RESUME,
                0,
                id,
            )
        };
        if thread.is_null() {
            return Err(io::Error::last_os_error());
        }
        let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
        if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != pid {
            return Err(io::Error::other("起動先が変わりました"));
        }
        if unsafe { ResumeThread(thread.as_raw_handle()) } != 1 {
            return Err(io::Error::other("処理を開始できませんでした"));
        }
        Ok(())
    }

    /// まだ終わっていない物の数。
    pub(crate) fn active(&self) -> io::Result<u32> {
        let mut ending = self.ending.lock().unwrap_or_else(|e| e.into_inner());
        ending.retain(|p| unsafe { WaitForSingleObject(p.as_raw_handle(), 0) } == WAIT_TIMEOUT);
        Ok(self.counted()?.max(ending.len() as u32))
    }

    fn counted(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // 戻り先は指定の構造体と同じ大きさで、呼び出しの間だけ書き込ませる。
        if unsafe {
            QueryInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(info.ActiveProcesses)
    }

    pub(crate) fn stop(&self) -> io::Result<()> {
        // 対象は起動前に作ったこのジョブだけ。プロセス名や番号では停止しない。
        if self.counted()? == 0 {
            return Ok(());
        }
        // 指示の後では一覧から消えるので、先につかむ。つかめなくても、止める指示は必ず出す。
        let members = self.members(0);
        if unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        self.wait_for(members?);
        Ok(())
    }

    fn wait_for(&self, members: Vec<(u32, OwnedHandle)>) {
        self.ending.lock().unwrap_or_else(|e| e.into_inner()).extend(members.into_iter().map(|(_, process)| process));
    }

    /// AI を止める。AI が開いた利用者の窓は、保存していない中身ごと消えてしまうので残す。
    pub(crate) fn stop_ai(&self) -> io::Result<()> {
        let members = self.members(PROCESS_TERMINATE)?;
        let kept = windowed(&members);
        if kept.is_empty() {
            self.spared.store(false, Ordering::Release);
            return self.stop();
        }
        // 残した窓が、UNICREW と一緒に終わらないようにする。
        self.limit(0)?;
        self.spared.store(true, Ordering::Release);
        let ending: Vec<_> = members.into_iter().filter(|(pid, _)| !kept.contains(pid)).collect();
        for (_, process) in &ending {
            unsafe { TerminateProcess(process.as_raw_handle(), 1) };
        }
        self.wait_for(ending);
        Ok(())
    }

    /// 止めた AI のうち、まだ終わっていない物の数。残した窓は数えない。止める間に生まれた物も止める。
    pub(crate) fn left(&self) -> io::Result<u32> {
        if !self.spared.load(Ordering::Acquire) {
            return self.active();
        }
        self.stop_ai()?;
        if !self.spared.load(Ordering::Acquire) {
            return self.active();
        }
        let mut ending = self.ending.lock().unwrap_or_else(|e| e.into_inner());
        ending.retain(|p| unsafe { WaitForSingleObject(p.as_raw_handle(), 0) } == WAIT_TIMEOUT);
        Ok(ending.len() as u32)
    }

    /// ジョブの中の物。rights は、つかむときに足す権利。
    fn members(&self, rights: u32) -> io::Result<Vec<(u32, OwnedHandle)>> {
        // 先頭に数が2つ、続けて番号が並ぶ。usize で確保すれば、並びの境目も合う。
        let head = std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList) / size_of::<usize>();
        let mut list = vec![0usize; 64];
        while unsafe {
            QueryInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectBasicProcessIdList,
                list.as_mut_ptr().cast(),
                size_of_val(list.as_slice()) as u32,
                null_mut(),
            )
        } == 0
        {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_MORE_DATA as i32) || list.len() > 65_536 {
                return Err(error);
            }
            list = vec![0; list.len() * 2];
        }
        let count = unsafe { (*list.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()).NumberOfProcessIdsInList };
        Ok(list[head..].iter().take(count as usize).filter_map(|&pid| {
            let process = unsafe {
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | rights, 0, pid as u32)
            };
            if process.is_null() {
                return None;
            }
            let process = unsafe { OwnedHandle::from_raw_handle(process) };
            // 開くまでの間に終わって、番号が別の物に使い回されることがある。
            let mut ours = 0;
            let asked = unsafe {
                IsProcessInJob(process.as_raw_handle(), self.job.as_raw_handle(), &mut ours)
            };
            (asked != 0 && ours != 0).then_some((pid as u32, process))
        }).collect())
    }
}
