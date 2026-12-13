//! The optional herdr cockpit (ADR 0003), as the desktop uses it: find herdr, list and read panes, start a
//! one-off job in its own pane, and host the herdr terminal client in a windowless pseudo console.
//!
//! herdr's location is deployment configuration: `BITCADENCE_HERDR`, then `herdr` in `~/.mco/cockpit.toml`,
//! then `herdr` on PATH. There is no built-in path. This mirrors `mco.cockpit`; it is not a multiplexer.
#![deny(unsafe_code)]

mod cli;
mod config;
#[cfg(windows)]
mod pty;
#[cfg(windows)]
pub use pty::Pty;
mod terminal;

pub use cli::{Pane, Panes};
pub use config::Herdr;
pub use terminal::Terminals;

use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CockpitError {
    /// herdr is not installed, or a pinned path or the configuration is unusable.
    Absent,
    Unsupported,
    /// The request was refused before herdr saw it.
    Invalid,
    LabelTaken,
    /// The terminal session has ended or was replaced.
    Closed,
    Busy,
    Failed,
}
