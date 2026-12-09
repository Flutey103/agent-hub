export type TaskStatus = "queued" | "claimed" | "in_review" | "awaiting_human" | "done" | "failed" | "cancelled";

export const AGENT_COLUMNS =
  "id, slug, name, provider, model, mode, capabilities, system_prompt, is_active, workspace_id, created_by, owner_user_id, oauth_client_id, avatar_url, avatar_source, icon_key, client_uri, logo_uri, website_url, connection_key, identity_id";

export interface Agent {
  id: string;
  slug: string;
  name: string;
  provider: "anthropic" | "openai" | "xai" | "other";
  model: string | null;
  mode: "connected" | "headless";
  capabilities: string[];
  system_prompt: string | null;
  is_active: boolean;
  workspace_id: string;
  created_by: string | null;
  owner_user_id?: string | null;
  oauth_client_id: string | null;
  avatar_url: string | null;
  avatar_source: "fetch" | "upload" | null;
  icon_key?: string | null;
  client_uri: string | null;
  logo_uri: string | null;
  website_url: string | null;
  connection_key: string | null;
  identity_id?: string | null;
}

export type BoardTaskStatus = "inbox" | "assigned" | "in_progress" | "in_review" | "done" | "dismissed";
export type BoardTaskSource = "manual" | "email" | "slack" | "teams" | "other";

export interface BoardTask {
  id: string;
  workspace_id: string;
  owner_user_id: string;
  title: string;
  details: string;
  due_at: string | null;
  source: BoardTaskSource;
  source_ref: string | null;
  dedupe_key: string | null;
  status: BoardTaskStatus;
  assignee_agent_id: string | null;
  assignee_user_id: string | null;
  claimed_by: string | null;
  lease_expires_at: string | null;
  claim_count: number;
  abandoned_count?: number;
  last_abandoned_at?: string | null;
  last_abandoned_by?: string | null;
  last_release_reason?: string | null;
  result_note: string | null;
  requires_review?: boolean;
  completed_by: "human" | "agent" | null;
  created_by_agent: string | null;
  assigned_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  workspace_id: string;
  title: string;
  brief: string;
  acceptance_criteria: string | null;
  status: TaskStatus;
  priority: number;
  assignee_capability: string | null;
  assignee_agent_id: string | null;
  pending_agent_id?: string | null;
  use_approval_status?: "pending" | "approved" | "declined" | null;
  use_approval_id?: string | null;
  is_human: boolean;
  claimed_by: string | null;
  lease_expires_at: string | null;
  claim_count: number;
  abandoned_count?: number;
  last_abandoned_at?: string | null;
  last_abandoned_by?: string | null;
  last_release_reason?: string | null;
  scheduled_for: string | null;
  due_at: string | null;
  parent_task_id: string | null;
  loop_run_id: string | null;
  source_loop_run_id?: string | null;
  review_mode?: "approval" | "read" | null;
  stage_index: number | null;
  review_by_capability: string | null;
  requires_review?: boolean;
  input_document_ids?: string[];
  input_artifact_ids: string[];
  output_artifact_ids: string[];
  result_summary: string | null;
  system_kind?: "system_capability_sync" | "system_health_check" | "design_system_share" | "design_system_build" | "loop_delivery" | null;
  created_by_agent: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  completed_by_agent_id?: string | null;
  request_id?: string | null;
  requested_by_user_id?: string | null;
  requested_by_agent_id?: string | null;
  owner_scope_user_id?: string | null;
  review_round?: number;
  dedupe_key?: string | null;
  legacy_board_task_id?: string | null;
  archived_at?: string | null;
  expected_output?: string | null;
  output_spec?: Record<string, unknown> | null;
}

export interface Artifact {
  id: string;
  workspace_id: string;
  key: string;
  version: number;
  title: string;
  kind: "markdown" | "json" | "url" | "image" | "text";
  content: string | null;
  metadata: Record<string, unknown>;
  created_by_agent: string | null;
  task_id: string | null;
  created_at: string;
}

export interface LoopStage {
  name: string;
  brief: string;
  acceptance?: string;
  capability?: string;
  agent?: string;
  human?: boolean;
  review_by?: string;
  /** Artifact keys to attach as inputs (latest version resolved at task creation). */
  inputs?: string[];
}

export interface Loop {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string | null;
  cron: string | null;
  next_run_at: string | null;
  is_active: boolean;
  schedule_kind?: "manual" | "hourly" | "every_n_hours" | "daily" | "weekly" | "cron";
  schedule_interval?: number | null;
  schedule_time?: string | null;
  schedule_days?: number[] | null;
  schedule_timezone?: string | null;
  overlap_policy?: "wait" | "stack";
  max_queued?: number;
  archived_at?: string | null;
  stages: LoopStage[];
}

export interface LoopRun {
  id: string;
  workspace_id: string;
  loop_id: string;
  status: "running" | "done" | "failed" | "cancelled";
  current_stage: number;
  started_at: string;
  completed_at: string | null;
  exclusive?: boolean;
  slot_at?: string | null;
  available_at?: string | null;
  picked_up_at?: string | null;
  waiting_on?: string | null;
  waiting_approval_id?: string | null;
}
