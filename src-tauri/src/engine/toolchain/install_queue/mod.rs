mod archive_index;
mod archives;
mod jobs;
mod queue;

#[cfg(test)]
mod tests;

pub(crate) use archive_index::{collect_archives_from_index, is_safe_archive_file_name};
pub(crate) use archives::prefetch_core_archives;
pub(crate) use jobs::load_persisted_jobs_from;
pub use jobs::CoreInstallJob;
pub use queue::{clear_jobs_on_user_cancel, enqueue_and_wait, pause_pending_jobs_on_startup};
pub(crate) use queue::{
    delete_core_job, emit_downloads_updated, enqueue_background_with_detail, pause_core_job,
    resume_core_job, wait_cancelled, CoreEnqueueDetail,
};
#[cfg(feature = "proprietary")]
pub(crate) use queue::{enqueue_background_if_missing, CoreQueueStatus};
