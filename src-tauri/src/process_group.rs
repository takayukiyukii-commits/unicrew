//! 作業場所のコマンドと文字起こしで、今回起動した子だけをまとめて管理する。
#[cfg(unix)]
use std::io;
#[cfg(unix)]
use tokio::process::{Child, Command};

#[cfg(windows)]
pub(crate) use crate::providers::ProcessGroup;
#[cfg(unix)]
pub(crate) struct ProcessGroup(i32);

#[cfg(unix)]
impl ProcessGroup {
    pub(crate) fn task(cmd: &mut Command) -> io::Result<(Child, Self)> {
        let child = cmd.process_group(0).spawn()?;
        let id = child
            .id()
            .and_then(|id| i32::try_from(id).ok())
            .filter(|&id| id > 1)
            .ok_or_else(|| io::Error::other("起動先の確認ができません"))?;
        Ok((child, Self(id)))
    }

    /// Windows と名前をそろえる。1回の依頼ごとに起動する AI も、同じまとめ方をする。
    pub(crate) fn launch(cmd: &mut Command) -> io::Result<(Child, Self)> {
        Self::task(cmd)
    }

    pub(crate) fn stop(&self) -> io::Result<()> {
        self.signal(libc::SIGKILL)
    }

    /// 自分で片付けてから終わるよう頼む。待って残った物は stop で終える。
    pub(crate) fn ask_to_end(&self) -> io::Result<()> {
        self.signal(libc::SIGTERM)
    }

    fn signal(&self, signal: i32) -> io::Result<()> {
        // 自分で作った独立したプロセスグループだけに送る。
        if unsafe { libc::killpg(self.0, signal) } != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        Ok(())
    }

    /// Windows と名前をそろえる。窓を持つ物は見分けない（macOS の open は別のまとまりで動くので入らない）。
    pub(crate) fn stop_ai(&self) -> io::Result<()> {
        self.stop()
    }

    pub(crate) fn left(&self) -> io::Result<u32> {
        // 直接の子は、終わっても引き取るまで残りに数えられる。アプリの終了では、ほかに引き取る所が無い。
        unsafe { libc::waitpid(self.0, std::ptr::null_mut(), libc::WNOHANG) };
        self.active()
    }

    pub(crate) fn active(&self) -> io::Result<u32> {
        if unsafe { libc::killpg(self.0, 0) } == 0 {
            return Ok(1);
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ESRCH) => Ok(0),
            // macOS は、終わって片付けを待つだけの物しか残っていないときにこう答える。
            Some(libc::EPERM) => Ok(1),
            _ => Err(error),
        }
    }
}
