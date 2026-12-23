#[cfg(windows)]
use std::ptr;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// RAII wrapper around an anonymous Windows Job Object configured with
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so detached/grandchild processes
/// (`esptool.exe`, `avrdude.exe`, `cc1plus.exe`) never leak on cancel, timeout, or drop.
#[cfg(windows)]
pub(crate) struct WinJobGuard(isize);

#[cfg(windows)]
impl WinJobGuard {
    pub(crate) fn attach(child: &tokio::process::Child) -> Option<Self> {
        let process_handle = child.raw_handle()? as HANDLE;
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if configured == 0 || AssignProcessToJobObject(job, process_handle) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Self(job as isize))
        }
    }

    pub(crate) fn terminate(&self) {
        let job = self.0 as HANDLE;
        if !job.is_null() {
            unsafe {
                TerminateJobObject(job, 1);
            }
        }
    }
}

pub(crate) async fn kill_child_tree_async(
    job: Option<&WinJobGuard>,
    child: &tokio::process::Child,
) {
    if let Some(j) = job {
        j.terminate();
    } else if let Some(pid) = child.id() {
        let _ = tokio::task::spawn_blocking(move || {
            crate::engine::platform::kill_process_tree_win(pid)
        })
        .await;
    }
}

pub(crate) fn kill_child_tree_on_drop(job: Option<WinJobGuard>, child: &mut tokio::process::Child) {
    if let Some(j) = job {
        j.terminate();
    } else if matches!(child.try_wait(), Ok(None)) {
        if let Some(pid) = child.id() {
            crate::engine::platform::kill_process_tree_win(pid);
        }
    }
}

#[cfg(windows)]
impl Drop for WinJobGuard {
    fn drop(&mut self) {
        let job = self.0 as HANDLE;
        if !job.is_null() {
            unsafe {
                CloseHandle(job);
            }
            self.0 = 0;
        }
    }
}
