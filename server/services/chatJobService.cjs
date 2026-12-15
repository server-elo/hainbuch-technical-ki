// In-memory background chat job registry so Fred keeps working even if the user
// closes or backgrounds the app, and seamlessly delivers the finished answer on return.

const JOB_TTL_MS = 10 * 60 * 1000; // Keep finished jobs 10 minutes for reconnect recovery
const MAX_JOBS = 40;
const MAX_PARTIAL_CHARS = 64 * 1024;
const jobs = new Map();

function pruneOldJobs() {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (job.status !== "running" && now - job.updatedAt > JOB_TTL_MS) {
      jobs.delete(id);
    } else if (job.status === "running" && now - job.createdAt > 15 * 60 * 1000) {
      try { job.aborter?.abort(); } catch {}
      jobs.delete(id);
    }
  }
}

const cleanupTimer = setInterval(pruneOldJobs, 2 * 60 * 1000);
cleanupTimer.unref?.();

function createJob({ requestId, userId, questionText, aborter }) {
  if (!requestId) return null;
  const now = Date.now();
  const job = {
    requestId: String(requestId),
    userId: String(userId || ""),
    questionText: String(questionText || "").slice(0, 500),
    status: "running",
    stage: "intent",
    label: "",
    infos: [],
    partialText: "",
    result: null,
    error: null,
    errorCode: null,
    clientDisconnected: false,
    aborter: aborter || null,
    createdAt: now,
    updatedAt: now,
  };
  if (jobs.size >= MAX_JOBS) {
    pruneOldJobs();
    if (jobs.size >= MAX_JOBS) {
      const oldest = jobs.keys().next().value;
      if (oldest) jobs.delete(oldest);
    }
  }
  jobs.set(job.requestId, job);
  return job;
}

function updateJobStage(requestId, stage, label) {
  const job = jobs.get(requestId);
  if (!job || job.status !== "running") return;
  if (stage) job.stage = stage;
  if (label) job.label = label;
  job.updatedAt = Date.now();
}

function appendJobInfo(requestId, label) {
  const job = jobs.get(requestId);
  if (!job || job.status !== "running" || !label) return;
  if (job.infos.length < 24) job.infos.push(label);
  job.updatedAt = Date.now();
}

function appendJobDelta(requestId, text) {
  const job = jobs.get(requestId);
  if (!job || job.status !== "running" || !text) return;
  if (job.partialText.length < MAX_PARTIAL_CHARS) {
    job.partialText += text.slice(0, MAX_PARTIAL_CHARS - job.partialText.length);
  }
  job.updatedAt = Date.now();
}

function markClientDisconnected(requestId) {
  const job = jobs.get(requestId);
  if (!job) return;
  job.clientDisconnected = true;
  job.updatedAt = Date.now();
}

function isClientDisconnected(requestId) {
  const job = jobs.get(requestId);
  return Boolean(job && job.clientDisconnected);
}

function completeJob(requestId, result) {
  const job = jobs.get(requestId);
  if (!job) return;
  job.status = "done";
  job.result = result;
  job.aborter = null;
  job.updatedAt = Date.now();
}

function failJob(requestId, code, message) {
  const job = jobs.get(requestId);
  if (!job) return;
  job.status = "error";
  job.errorCode = code || "llm_error";
  job.error = message || "LLM-Fehler — bitte erneut versuchen.";
  job.aborter = null;
  job.updatedAt = Date.now();
}

function cancelJob(requestId, userId) {
  const job = jobs.get(requestId);
  if (!job) return false;
  if (job.userId && String(userId || "") !== job.userId) return false;
  job.status = "cancelled";
  job.updatedAt = Date.now();
  try { job.aborter?.abort(); } catch {}
  job.aborter = null;
  return true;
}

function getJobSnapshot(requestId, userId) {
  const job = jobs.get(String(requestId || ""));
  if (!job) return null;
  if (job.userId && String(userId || "") !== job.userId) return null;
  return {
    requestId: job.requestId,
    status: job.status,
    stage: job.stage,
    label: job.label,
    infos: job.infos,
    partialText: job.partialText,
    result: job.status === "done" ? job.result : null,
    error: job.status === "error" ? job.error : null,
    errorCode: job.status === "error" ? job.errorCode : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

module.exports = {
  createJob,
  updateJobStage,
  appendJobInfo,
  appendJobDelta,
  markClientDisconnected,
  isClientDisconnected,
  completeJob,
  failJob,
  cancelJob,
  getJobSnapshot,
};
