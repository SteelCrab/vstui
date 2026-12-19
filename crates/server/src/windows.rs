//! Windows program lookup and process-tree ownership shared by terminals and agents.
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::ptr;

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};

/// A handle stays tied to these children even after process IDs are reused.
pub(crate) struct Job(OwnedHandle);

impl Job {
    pub fn new() -> io::Result<Self> {
        // SAFETY: null arguments create an unnamed, non-inheritable job.
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW transferred ownership of this handle.
        let job = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the class, size and pointer refer to the same live structure.
        if unsafe {
            SetInformationJobObject(handle, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size_of_val(&limits) as u32)
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    pub fn attach(&self, child: BorrowedHandle<'_>) -> io::Result<()> {
        // SAFETY: both handles remain owned for the duration of this call.
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn terminate(&self) {
        // SAFETY: the job is owned and is never looked up by process ID.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}

// A bare program name must never prefer an executable in the open project
// over an installed program on PATH. Node-based agent CLIs often use .cmd.
pub fn program(name: &str, directory: &Path, path: &OsStr, scripts: bool) -> Option<PathBuf> {
    let runnable = |path: PathBuf| {
        if path.extension().is_some() {
            return path.is_file().then_some(path);
        }
        let extensions: &[&str] = if scripts { &["exe", "com", "cmd", "bat"] } else { &["exe", "com"] };
        extensions.iter().map(|ext| path.with_extension(ext)).find(|path| path.is_file())
    };
    if name.contains(['/', '\\', ':']) {
        return runnable(directory.join(name));
    }
    std::env::split_paths(path).filter(|dir| dir.is_absolute()).find_map(|dir| runnable(dir.join(name)))
}

pub fn terminal_program(name: &str, directory: &Path, env: &[(OsString, OsString)]) -> Option<PathBuf> {
    let path = env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.as_os_str()).unwrap_or_default();
    program(name, directory, path, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::AsHandle;
    use std::process::Stdio;

    #[test]
    fn path_lookup_finds_agent_shims_without_running_project_files() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let bin = root.path().join("bin with spaces");
        std::fs::create_dir(&bin)?;
        std::fs::write(root.path().join("codex.exe"), "")?;
        std::fs::write(bin.join("codex.cmd"), "")?;
        assert_eq!(program("codex", root.path(), bin.as_os_str(), true), Some(bin.join("codex.cmd")));
        assert_eq!(program("codex", root.path(), bin.as_os_str(), false), None);
        std::fs::write(bin.join("codex.exe"), "")?;
        assert_eq!(program("codex", root.path(), bin.as_os_str(), true), Some(bin.join("codex.exe")));
        Ok(())
    }

    #[test]
    fn cancelling_the_job_stops_a_command_waiting_on_input() -> io::Result<()> {
        let job = Job::new()?;
        let program = crate::agents::find_program("cmd.exe").ok_or_else(|| io::Error::other("missing command shell"))?;
        let mut child = crate::agents::child_command(&program, None)
            .args(["/d", "/q"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let input = child.stdin.take();
        job.attach(child.as_handle())?;
        job.terminate();
        let status = child.wait()?;
        drop(input);
        assert_eq!(status.code(), Some(1));
        Ok(())
    }
}
