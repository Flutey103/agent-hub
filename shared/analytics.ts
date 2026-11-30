import { cadenceHours } from "./service-flag.js";
import { CONNECTOR_CARDS, connectorFor, type ConnectorMatch } from "./connectors.js";

/** A check-in that is asked to finish more than this is overloaded. */
export const LOAD_THRESHOLD = 6;
/** The load a suggested cadence aims for. */
export const COMFORTABLE_TASKS = 3;
const SUGGESTED_HOURS = [1, 2, 3, 4, 6, 8, 12, 24];

export type RangeDays = 7 | 30 | 90;

export interface AnalyticsTask {
  id: string;
  status: string;
  assignee_agent_id: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface AnalyticsActivity {
  agent_id: string | null;
  task_id: string | null;
  event: string;
  created_at: string;
}

export interface AnalyticsCall {
  agent_id: string | null;
  tool: string;
  created_at: string;
}

export interface AnalyticsRun {
  id: string;
  loop_id: string;
  status: string;
  available_at?: string | null;
  picked_up_at?: string | null;
  exclusive?: boolean | null;
  started_at?: string | null;
}

export interface AnalyticsSlot {
  id: string;
  agent_id: string | null;
  loop_id: string;
  loop_run_id?: string | null;
  kind: string;
  created_at: string;
}

export interface AnalyticsApproval {
  id: string;
  agent_id: string | null;
  status: string;
  created_at: string;
  resolved_at?: string | null;
}

export interface AnalyticsRework {
  id: string;
  agent_id: string | null;
  created_at: string;
}

export interface LoadLoop {
  id: string;
  name: string;
  is_active: boolean;
  schedule_kind?: string | null;
  schedule_interval?: number | null;
  overlap_policy?: "wait" | "stack" | string | null;
  max_queued?: number | null;
}

export interface LoadStep {
  loop_id: string;
  position: number;
  kind: string;
  agent_id: string | null;
}

export interface MetricInput {
  now?: Date;
  days: RangeDays;
  agentId: string;
  tasks: AnalyticsTask[];
  activity: AnalyticsActivity[];
  calls: AnalyticsCall[];
  runs: AnalyticsRun[];
  slots: AnalyticsSlot[];
  approvals: AnalyticsApproval[];
  reworks: AnalyticsRework[];
  checkInKind?: string | null;
  firstAgentLoopIds?: string[];
}

export interface AgentMetrics {
  completed: number;
  released: number;
  failed: number;
  completionRate: number | null;
  pickupMedianMs: number | null;
  pickupP90Ms: number | null;
  completeMedianMs: number | null;
  completeP90Ms: number | null;
  onTime: number;
  missed: number;
  queueDepth: number;
  stackedBacklog: number;
  expectedCheckIns: number | null;
  actualCheckIns: number;
  adherence: number | null;
  tasksPerCheckIn: number | null;
  approvals: number;
  reworks: number;
  approvalRate: number | null;
}

export interface TrendPoint {
  label: string;
  completed: number;
  missed: number;
}

export interface LoadAdvice {
  expected: number;
  suggestedHours: number;
  platform: string;
  headline: string;
  body: string;
  hitsCap: boolean;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 90) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function formatRate(rate: number | null): string {
  if (rate == null) return "—";
  return `${Math.round(rate * 100)}%`;
}

function inWindow(iso: string | null | undefined, since: number, until: number): boolean {
  if (!iso) return false;
  const time = new Date(iso).getTime();
  return time >= since && time <= until;
}

export function expectedCheckIns(kind: string | null | undefined, days: number, now = new Date()): number | null {
  if (kind === "hourly") return days * 24;
  if (kind === "daily") return days;
  if (kind === "weekdays") {
    let count = 0;
    for (let offset = 0; offset < days; offset += 1) {
      const day = new Date(now);
      day.setDate(day.getDate() - offset);
      const weekDay = day.getDay();
      if (weekDay !== 0 && weekDay !== 6) count += 1;
    }
    return count;
  }
  return null;
}

function arrivals(loop: LoadLoop, agentHours: number): number {
  const loopHours = cadenceHours(loop.schedule_kind, loop.schedule_interval);
  if (!loopHours) return 0;
  const raw = agentHours / loopHours;
  if ((loop.overlap_policy ?? "wait") === "stack") return Math.min(loop.max_queued ?? 5, raw);
  return Math.min(1, raw);
}

export function expectedTasksPerCheckIn(agentHours: number | null, loops: LoadLoop[]): { expected: number; hitsCap: boolean } {
  if (!agentHours) return { expected: 0, hitsCap: false };
  let expected = 0;
  let hitsCap = false;
  for (const loop of loops) {
    const loopHours = cadenceHours(loop.schedule_kind, loop.schedule_interval);
    if (!loopHours) continue;
    const raw = agentHours / loopHours;
    if ((loop.overlap_policy ?? "wait") === "stack" && raw >= (loop.max_queued ?? 5)) hitsCap = true;
    expected += arrivals(loop, agentHours);
  }
  return { expected: Math.round(expected * 10) / 10, hitsCap };
}

export function suggestCadenceHours(loops: LoadLoop[]): number {
  for (const hours of SUGGESTED_HOURS) {
    if (expectedTasksPerCheckIn(hours, loops).expected <= COMFORTABLE_TASKS && !expectedTasksPerCheckIn(hours, loops).hitsCap) return hours;
  }
  return 1;
}

export function platformLabel(agent: ConnectorMatch): string {
  const id = connectorFor(agent);
  return CONNECTOR_CARDS.find((card) => card.id === id)?.name ?? "your client";
}

export function loadMismatch(input: {
  agent: ConnectorMatch & { check_in_kind?: string | null };
  loops: LoadLoop[];
  steps: LoadStep[];
  queueDepth?: number;
  observedPerCheckIn?: number | null;
}): LoadAdvice | null {
  const agentHours = cadenceHours(input.agent.check_in_kind);
  if (!agentHours) return null;
  const owned = input.loops.filter((loop) => {
    if (!loop.is_active) return false;
    const first = input.steps.filter((step) => step.loop_id === loop.id).slice().sort((left, right) => left.position - right.position)[0];
    return first?.kind === "agent" && first.agent_id === input.agent.id;
  });
  if (!owned.length) return null;
  const load = expectedTasksPerCheckIn(agentHours, owned);
  const observed = input.observedPerCheckIn ?? 0;
  const queue = input.queueDepth ?? 0;
  const heavy = load.expected >= LOAD_THRESHOLD || load.hitsCap || observed >= LOAD_THRESHOLD || queue >= LOAD_THRESHOLD;
  if (!heavy) return null;
  const suggestedHours = suggestCadenceHours(owned);
  if (suggestedHours >= agentHours) return null;
  const platform = platformLabel(input.agent);
  const hourLabel = suggestedHours === 1 ? "hour" : "hours";
  return {
    expected: load.expected,
    suggestedHours,
    platform,
    hitsCap: load.hitsCap,
    headline: "Check-ins are too far apart",
    body: `Add more scheduled check-ins in ${platform}, e.g. every ${suggestedHours} ${hourLabel} to match your loops.`,
  };
}

export function agentMetrics(input: MetricInput): AgentMetrics {
  const now = input.now ?? new Date();
  const until = now.getTime();
  const since = until - input.days * 24 * 60 * 60 * 1000;
  const mine = (agentId: string | null) => agentId === input.agentId;
  const events = input.activity.filter((row) => mine(row.agent_id) && inWindow(row.created_at, since, until));
  const completed = events.filter((row) => row.event === "completed").length;
  const released = events.filter((row) => row.event === "released").length;
  const failed = events.filter((row) => row.event === "failed").length;
  const attempts = completed + released + failed;
  const completedIds = new Set(events.filter((row) => row.event === "completed" && row.task_id).map((row) => row.task_id));
  const completeDurations = input.tasks
    .filter((task) => completedIds.has(task.id) && task.completed_at && task.created_at)
    .map((task) => new Date(task.completed_at as string).getTime() - new Date(task.created_at).getTime())
    .filter((value) => value >= 0);

  const runAgent = new Map<string, string | null>();
  for (const slot of input.slots) {
    if ((slot.kind === "picked_up" || slot.kind === "late") && slot.loop_run_id) runAgent.set(slot.loop_run_id, slot.agent_id);
  }
  const pickup = input.runs
    .filter((run) => {
      if (!inWindow(run.picked_up_at, since, until) || !run.available_at || !run.picked_up_at) return false;
      const owner = runAgent.get(run.id) ?? null;
      if (owner) return owner === input.agentId;
      return (input.firstAgentLoopIds ?? []).includes(run.loop_id);
    })
    .map((run) => new Date(run.picked_up_at as string).getTime() - new Date(run.available_at as string).getTime())
    .filter((value) => value >= 0);

  const slots = input.slots.filter((slot) => mine(slot.agent_id) && inWindow(slot.created_at, since, until));
  const onTime = slots.filter((slot) => slot.kind === "picked_up").length;
  const missed = slots.filter((slot) => slot.kind === "skipped" || slot.kind === "late").length;
  const queueDepth = input.tasks.filter((task) => task.assignee_agent_id === input.agentId && (task.status === "queued" || task.status === "claimed")).length;
  const ownedLoops = new Set(input.firstAgentLoopIds ?? []);
  const stackedBacklog = input.runs.filter((run) => run.status === "running" && run.exclusive === false && ownedLoops.has(run.loop_id)).length;
  const actualCheckIns = input.calls.filter((call) => mine(call.agent_id) && call.tool === "list_my_tasks" && inWindow(call.created_at, since, until)).length;
  const expected = expectedCheckIns(input.checkInKind, input.days, now);
  const decided = input.approvals.filter((row) => mine(row.agent_id) && (row.status === "approved" || row.status === "changes_requested") && inWindow(row.resolved_at ?? row.created_at, since, until));
  const reworks = input.reworks.filter((row) => mine(row.agent_id) && inWindow(row.created_at, since, until)).length;
  const approvals = decided.filter((row) => row.status === "approved").length;
  return {
    completed,
    released,
    failed,
    completionRate: attempts ? completed / attempts : null,
    pickupMedianMs: percentile(pickup, 50),
    pickupP90Ms: percentile(pickup, 90),
    completeMedianMs: percentile(completeDurations, 50),
    completeP90Ms: percentile(completeDurations, 90),
    onTime,
    missed,
    queueDepth,
    stackedBacklog,
    expectedCheckIns: expected,
    actualCheckIns,
    adherence: expected ? Math.min(1, actualCheckIns / expected) : null,
    tasksPerCheckIn: actualCheckIns ? Math.round((completed / actualCheckIns) * 10) / 10 : null,
    approvals,
    reworks,
    approvalRate: approvals + reworks ? approvals / (approvals + reworks) : null,
  };
}

export function trend(input: MetricInput): TrendPoint[] {
  const now = input.now ?? new Date();
  const bucketDays = input.days === 90 ? 7 : 1;
  const buckets = Math.ceil(input.days / bucketDays);
  const points: TrendPoint[] = [];
  for (let index = buckets - 1; index >= 0; index -= 1) {
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    end.setDate(end.getDate() - index * bucketDays);
    const start = new Date(end);
    start.setDate(start.getDate() - (bucketDays - 1));
    start.setHours(0, 0, 0, 0);
    const since = start.getTime();
    const until = end.getTime();
    const completed = input.activity.filter((row) => row.agent_id === input.agentId && row.event === "completed" && inWindow(row.created_at, since, until)).length;
    const missed = input.slots.filter((slot) => slot.agent_id === input.agentId && (slot.kind === "skipped" || slot.kind === "late") && inWindow(slot.created_at, since, until)).length;
    const label = bucketDays === 1 ? `${start.getDate()}/${start.getMonth() + 1}` : `${start.getDate()}/${start.getMonth() + 1}`;
    points.push({ label, completed, missed });
  }
  return points;
}

export function firstAgentByLoop(steps: LoadStep[]): Map<string, string | null> {
  const grouped = new Map<string, LoadStep[]>();
  for (const step of steps) {
    const list = grouped.get(step.loop_id) ?? [];
    list.push(step);
    grouped.set(step.loop_id, list);
  }
  const owners = new Map<string, string | null>();
  for (const [loopId, list] of grouped) {
    const first = list.slice().sort((left, right) => left.position - right.position)[0];
    owners.set(loopId, first?.kind === "agent" ? first.agent_id : null);
  }
  return owners;
}
