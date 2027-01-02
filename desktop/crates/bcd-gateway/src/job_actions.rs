//! Typed desktop job operations. Credentials and routing stay native.
use super::{credentials, endpoint, is_uuid, Gateway, GatewayError, Job, Scrub, JOBS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    role: String,
    worker: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum JobAction {
    Create {
        id: String,
        title: String,
        instructions: String,
        target: Target,
        approval: bool,
    },
    Approve {
        id: String,
    },
    Reject {
        id: String,
        reason: String,
    },
    Retry {
        id: String,
    },
    Reassign {
        id: String,
        target: Target,
    },
}

#[derive(Serialize)]
pub struct JobActionReceipt {
    id: Option<String>,
}

pub(super) fn is_action_path(path: &str) -> bool {
    path.strip_prefix("/api/jobs/")
        .and_then(|tail| tail.split_once('/'))
        .is_some_and(|(id, action)| {
            is_uuid(id) && matches!(action, "approve" | "reject" | "retry" | "reassign")
        })
}

fn label(value: &str, limit: usize) -> bool {
    !value.trim().is_empty() && value.len() <= limit && !value.chars().any(char::is_control)
}

impl Target {
    fn validate(&self) -> bool {
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        };
        valid(&self.role) && self.worker.as_deref().is_none_or(valid)
    }

    fn description(&self) -> &str {
        self.worker.as_deref().unwrap_or(&self.role)
    }
}

impl JobAction {
    fn id(&self) -> &str {
        match self {
            Self::Create { id, .. }
            | Self::Approve { id }
            | Self::Reject { id, .. }
            | Self::Retry { id }
            | Self::Reassign { id, .. } => id,
        }
    }
}

fn operator_status(code: u16) -> bool {
    matches!(code, 200..=299)
}

#[cfg(test)]
#[test]
fn revoked_operator_is_not_ready() {
    assert!(!operator_status(401));
    assert!(!operator_status(503));
    assert!(!operator_status(302));
    assert!(operator_status(200));
    assert!(!operator_status(403));
}

impl Gateway {
    pub async fn operator_ready(&self) -> bool {
        let Ok(operator) = credentials::read().and_then(|board| credentials::operator(&board))
        else {
            return false;
        };
        let Ok(mut url) = endpoint(&operator.origin, "GET", JOBS) else {
            return false;
        };
        // A saved operator can be revoked while the read-only board stays healthy.
        // This operator must read job snapshots before submission. Each action
        // still requires its own server-side scope and native confirmation.
        url.query_pairs_mut()
            .append_pair("compact", "true")
            .append_pair("limit", "1");
        self.http
            .get(url)
            .timeout(super::READ_TIMEOUT)
            .bearer_auth(&operator.token)
            .send()
            .await
            .is_ok_and(|reply| operator_status(reply.status().as_u16()))
    }

    pub async fn job(&self, id: &str) -> Result<Job, GatewayError> {
        let board = credentials::read()?;
        self.job_with(&board, &board, id).await
    }

    async fn job_with(
        &self,
        board: &credentials::Credential,
        reader: &credentials::Credential,
        id: &str,
    ) -> Result<Job, GatewayError> {
        if !is_uuid(id) {
            return Err(GatewayError::Denied);
        }
        if let Ok(row) = self
            .get::<Value>(reader, &format!("{JOBS}/{id}"), &[])
            .await
        {
            if row["archived"].as_bool() == Some(true) {
                return Err(GatewayError::JobChanged);
            }
            return Ok(Scrub {
                secret: &reader.token,
            }
            .job(&row));
        }
        // Full records can be restricted to creators and workers. Check the
        // authenticated board first and the separate approval queue for older requests.
        if let Some(job) = self
            .jobs_with(board)
            .await?
            .into_iter()
            .find(|job| job.id == id)
        {
            return Ok(job);
        }
        self.approvals_with(board)
            .await?
            .jobs
            .into_iter()
            .find(|job| job.id == id)
            .ok_or(GatewayError::JobChanged)
    }

    pub async fn prepare_job_action(
        &self,
        action: JobAction,
    ) -> Result<PreparedJobAction, GatewayError> {
        if !is_uuid(action.id()) {
            return Err(GatewayError::Denied);
        }
        let board = credentials::read()?;
        let operator = credentials::operator(&board)?;
        if let JobAction::Create {
            id,
            title,
            instructions,
            target,
            approval,
        } = action
        {
            if !label(&title, 240)
                || instructions.trim().is_empty()
                || instructions.len() > 24000
                || instructions.contains('\0')
                || !target.validate()
            {
                return Err(GatewayError::Denied);
            }
            let question = format!(
                "Create job \"{title}\" for {} (role {})?\n\n{}",
                target.description(),
                target.role,
                if approval {
                    "Hold for approval."
                } else {
                    "Queue immediately, subject to gateway policy."
                }
            );
            return Ok(PreparedJobAction {
                operator,
                question,
                path: JOBS.into(),
                expected: None,
                request_id: Some(id.clone()),
                payload: json!({"id": id, "title": title, "description": instructions,
                    "input_payload": {"prompt": instructions}, "target_agent_role": target.role,
                    "target_agent_id": target.worker, "requires_approval": approval, "max_retries": 0}),
            });
        }
        let id = action.id().to_owned();
        let job = self.job_with(&board, &operator, &id).await?;
        let status = job.status.as_str();
        let (verb, payload, details) = match action {
            JobAction::Approve { .. } if status == "needs_approval" => {
                ("approve", json!({}), String::new())
            }
            JobAction::Reject { reason, .. } if status == "needs_approval" => {
                if !reason.is_empty() && !label(&reason, 500) {
                    return Err(GatewayError::Denied);
                }
                (
                    "reject",
                    json!({"reason": reason}),
                    format!("\n\nReason: {reason}"),
                )
            }
            JobAction::Retry { .. } if matches!(status, "failed" | "rejected" | "halted") => {
                ("retry", json!({}), String::new())
            }
            JobAction::Reassign { target, .. }
                if matches!(status, "failed" | "rejected" | "cancelled") =>
            {
                if !target.validate() {
                    return Err(GatewayError::Denied);
                }
                let details = format!(
                    "\n\nCreate a replacement for {} (role {}) and archive this attempt.",
                    target.description(),
                    target.role
                );
                (
                    "reassign",
                    json!({"target_agent_role": target.role, "target_agent_id": target.worker}),
                    details,
                )
            }
            _ => return Err(GatewayError::JobChanged),
        };
        let title: String = job
            .title
            .chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect();
        let question = format!(
            "{} job \"{title}\"?\n{id}{details}",
            match verb {
                "approve" => "Approve",
                "reject" => "Reject",
                "retry" => "Retry",
                _ => "Reassign",
            }
        );
        Ok(PreparedJobAction {
            operator,
            question,
            expected: Some(job),
            request_id: None,
            path: format!("{JOBS}/{id}/{verb}"),
            payload,
        })
    }

    pub async fn submit_job_action(
        &self,
        prepared: PreparedJobAction,
    ) -> Result<JobActionReceipt, GatewayError> {
        let board = credentials::read()?;
        if credentials::operator(&board)? != prepared.operator {
            return Err(GatewayError::OperatorRequired);
        }
        if let Some(expected) = prepared.expected {
            let current = self
                .job_with(&board, &prepared.operator, &expected.id)
                .await?;
            if current.status != expected.status
                || current.updated_at != expected.updated_at
                || current.title != expected.title
                || current.description != expected.description
                || current.target_agent_role != expected.target_agent_role
                || current.target_agent_id != expected.target_agent_id
            {
                return Err(GatewayError::JobChanged);
            }
        }
        let url = endpoint(&prepared.operator.origin, "POST", &prepared.path)?;
        let mut response = self
            .http
            .post(url)
            .bearer_auth(&prepared.operator.token)
            .json(&prepared.payload)
            .send()
            .await
            .map_err(|_| GatewayError::Unavailable)?;
        match response.status().as_u16() {
            200..=299 => {
                let mut id = prepared.request_id;
                if prepared.path.ends_with("/reassign") {
                    let mut document = Vec::new();
                    while let Ok(Some(chunk)) = response.chunk().await {
                        if document.len() + chunk.len() > super::MAX_DOCUMENT {
                            break;
                        }
                        document.extend_from_slice(&chunk);
                    }
                    // A success status means the old attempt may already be archived.
                    // A missing response body must not invite a second mutation.
                    id = serde_json::from_slice::<Value>(&document)
                        .ok()
                        .and_then(|row| {
                            row["job"]["id"]
                                .as_str()
                                .filter(|value| is_uuid(value))
                                .map(str::to_owned)
                        });
                }
                Ok(JobActionReceipt { id })
            }
            401 | 403 => Err(GatewayError::Rejected),
            400 | 404 | 409 | 422 => Err(GatewayError::JobChanged),
            _ => Err(GatewayError::Unavailable),
        }
    }
}

pub struct PreparedJobAction {
    operator: credentials::Credential,
    question: String,
    path: String,
    expected: Option<Job>,
    request_id: Option<String>,
    payload: Value,
}

impl PreparedJobAction {
    pub fn question(&self) -> &str {
        &self.question
    }
}
