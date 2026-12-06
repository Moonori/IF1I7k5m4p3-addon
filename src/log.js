// Request-level tracing is opt-in. Scheduler and error logs stay on always;
// per-request/per-stream lines are enabled only when debugging volume is wanted.
export function httpLogEnabled() {
  return process.env.F1_HTTP_LOG === '1';
}
