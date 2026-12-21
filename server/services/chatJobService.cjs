// In-memory background chat job registry so Fred keeps working even if the user
// closes or backgrounds the app, and seamlessly delivers the finished answer on return.

const JOB_TTL_MS = 10 * 60 * 1000; // Keep finished jobs 10 minutes for reconnect recovery
const MAX_JOBS = 80;
const MAX_PARTIAL_CHARS = 64 * 1024;
const jobs = new Map();

function makeJobKey(userId, requestId) {
  return `${String(userId || "__anon__")}:${String(requestId || "")}`;
}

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
  const uid = String(userId || "");
  const key = makeJobKey(uid, requestId);
  const now = Date.now();
  const job = {
    key,
    requestId: String(requestId),
    userId: uid,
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
      // Prefer evicting oldest completed/errored/cancelled job before touching active jobs
      let victimKey = null;
      for (const [k, existing] of jobs.entries()) {
        if (existing.status !== "running") {
          victimKey = k;
          break;
        }
      }
      if (!victimKey) {
        victimKey = jobs.keys().next().value;
        const victim = victimKey ? jobs.get(victimKey) : null;
        if (victim && victim.status === "running") {
          victim.status = "cancelled";
          try { victim.aborter?.abort(); } catch {}
          victim.aborter = null;
        }
      }
      if (victimKey) jobs.delete(victimKey);
    }
  }
  jobs.set(key, job);
  return job;
}

function updateJobStage(jobKey, stage, label) {
  const job = jobs.get(jobKey);
  if (!job || job.status !== "running") return;
  if (stage) job.stage = stage;
  if (label) job.label = label;
  job.updatedAt = Date.now();
}

function appendJobInfo(jobKey, label) {
  const job = jobs.get(jobKey);
  if (!job || job.status !== "running" || !label) return;
  if (job.infos.length < 24) job.infos.push(label);
  job.updatedAt = Date.now();
}

function appendJobDelta(jobKey, text) {
  const job = jobs.get(jobKey);
  if (!job || job.status !== "running" || !text) return;
  if (job.partialText.length < MAX_PARTIAL_CHARS) {
    job.partialText += text.slice(0, MAX_PARTIAL_CHARS - job.partialText.length);
  }
  job.updatedAt = Date.now();
}

function markClientDisconnected(jobKey) {
  const job = jobs.get(jobKey);
  if (!job) return;
  job.clientDisconnected = true;
  job.updatedAt = Date.now();
}

function isClientDisconnected(jobKey) {
  const job = jobs.get(jobKey);
  return Boolean(job && job.clientDisconnected);
}

function completeJob(jobKey, result) {
  const job = jobs.get(jobKey);
  if (!job || job.status === "cancelled") return;
  job.status = "done";
  job.result = result;
  job.aborter = null;
  job.updatedAt = Date.now();
}

function failJob(jobKey, code, message) {
  const job = jobs.get(jobKey);
  if (!job || job.status === "cancelled") return;
  job.status = "error";
  job.errorCode = code || "llm_error";
  job.error = message || "LLM-Fehler — bitte erneut versuchen.";
  job.aborter = null;
  job.updatedAt = Date.now();
}

function cancelJob(requestId, userId) {
  const uid = String(userId || "");
  const job = jobs.get(makeJobKey(uid, requestId));
  if (!job) return false;
  if (job.userId !== uid) return false;
  job.status = "cancelled";
  job.updatedAt = Date.now();
  try { job.aborter?.abort(); } catch {}
  job.aborter = null;
  return true;
}

function getJobSnapshot(requestId, userId) {
  const uid = String(userId || "");
  const job = jobs.get(makeJobKey(uid, requestId));
  if (!job) return null;
  if (job.userId !== uid) return null;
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
  makeJobKey,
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
