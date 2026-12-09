// Aggregate, credential-free probe telemetry. Durations and result states are
// bounded to two fixed probe kinds; no account or stream identity is recorded.

function emptyMetric() {
  return {
    count: 0,
    totalMs: 0,
    lastMs: 0,
    maxMs: 0,
    states: { alive: 0, dead: 0, busy: 0, unknown: 0 },
  };
}

const metrics = { detailed: emptyMetric(), lightweight: emptyMetric() };
const rolling = { running: false, nextWakeAt: null };

export function recordProbeMetric(kind, state, durationMs) {
  const metric = metrics[kind];
  if (!metric) return;
  const duration = Math.max(0, Number(durationMs) || 0);
  metric.count += 1;
  metric.totalMs += duration;
  metric.lastMs = duration;
  metric.maxMs = Math.max(metric.maxMs, duration);
  const resultState = Object.hasOwn(metric.states, state) ? state : 'unknown';
  metric.states[resultState] += 1;
}

export function setRollingTelemetry({ running, nextWakeAt } = {}) {
  if (running !== undefined) rolling.running = Boolean(running);
  if (nextWakeAt !== undefined) rolling.nextWakeAt = nextWakeAt;
}

function snapshot(metric) {
  return {
    count: metric.count,
    totalMs: metric.totalMs,
    lastMs: metric.lastMs,
    maxMs: metric.maxMs,
    averageMs: metric.count ? metric.totalMs / metric.count : 0,
    states: { ...metric.states },
  };
}

export function getProbeTelemetry() {
  return {
    detailed: snapshot(metrics.detailed),
    lightweight: snapshot(metrics.lightweight),
    rolling: { ...rolling },
  };
}
