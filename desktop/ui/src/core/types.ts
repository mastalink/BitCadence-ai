/** The shapes every screen renders. Both transports produce exactly these. */
export type Job = {
  id: string;
  title: string;
  description: string;
  status: string;
  target_agent_role: string;
  target_agent_id: string;
  source_agent_id: string;
  leased_by_instance_id: string;
  priority: number;
  created_at: string;
  updated_at: string;
  started_at: string;
  completed_at: string;
  approved_by: string;
  error_message: string;
  /** A worker's progress sentence, or empty when it is structured or looks sensitive. */
  progress: string;
  progress_at: string;
  result: string;
  score_run: string;
  score_id: string;
  attempt: number;
  workflow: string;
};

export type JobEvent = {
  id: string;
  job_id: string;
  event: string;
  actor_id: string;
  actor_role: string;
  created_at: string;
  job_title: string;
  job_status: string;
};

export type Approvals = { jobs: Job[]; truncated: boolean };
