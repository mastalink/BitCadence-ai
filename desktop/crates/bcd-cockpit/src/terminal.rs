//! At most one herdr terminal client at a time, owned natively. The webview holds only a session number.

use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc, Mutex, PoisonError,
};

use crate::{CockpitError, Herdr};

const MAX_COLUMNS: u16 = 500;
const MAX_ROWS: u16 = 300;
const MAX_INPUT: usize = 32 * 1024;

#[cfg(windows)]
use crate::pty::Pty;

/// Pseudo consoles are a Windows feature here; elsewhere opening one is refused.
#[cfg(not(windows))]
struct Pty;

#[cfg(not(windows))]
impl Pty {
    fn spawn(_: &std::path::Path, _: &[&str], _: u16, _: u16) -> Result<Self, CockpitError> {
        Err(CockpitError::Unsupported)
    }
    fn read(&self) -> Result<Vec<u8>, CockpitError> {
        Err(CockpitError::Unsupported)
    }
    fn write(&self, _: &[u8]) -> Result<(), CockpitError> {
        Err(CockpitError::Unsupported)
    }
    fn resize(&self, _: u16, _: u16) -> Result<(), CockpitError> {
        Err(CockpitError::Unsupported)
    }
    fn close(&self) {}
}

fn size(columns: u16, rows: u16) -> Result<(u16, u16), CockpitError> {
    if (1..=MAX_COLUMNS).contains(&columns) && (1..=MAX_ROWS).contains(&rows) {
        Ok((columns, rows))
    } else {
        Err(CockpitError::Invalid)
    }
}

/// All methods block briefly; call them off the UI thread.
#[derive(Default)]
pub struct Terminals {
    current: Mutex<Option<(u32, Arc<Pty>)>>,
    last: AtomicU32,
}

impl Terminals {
    /// Start `herdr --session <name>`, ending any client that is still open.
    pub fn open(&self, herdr: &Herdr, columns: u16, rows: u16) -> Result<u32, CockpitError> {
        let (columns, rows) = size(columns, rows)?;
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((_, old)) = current.take() {
            old.close();
        }
        let pty = Pty::spawn(&herdr.exe, &["--session", &herdr.session], columns, rows)?;
        let id = self.last.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        *current = Some((id, Arc::new(pty)));
        Ok(id)
    }

    fn get(&self, id: u32) -> Result<Arc<Pty>, CockpitError> {
        match &*self.current.lock().unwrap_or_else(PoisonError::into_inner) {
            Some((open, pty)) if *open == id => Ok(pty.clone()),
            _ => Err(CockpitError::Closed),
        }
    }

    /// Output since the last read, waiting briefly when there is none. `Closed` once the client is gone.
    pub fn read(&self, id: u32) -> Result<Vec<u8>, CockpitError> {
        let result = self.get(id)?.read();
        if result == Err(CockpitError::Closed) {
            self.close(id);
        }
        result
    }

    pub fn write(&self, id: u32, data: &str) -> Result<(), CockpitError> {
        if data.is_empty() || data.len() > MAX_INPUT {
            return Err(CockpitError::Invalid);
        }
        self.get(id)?.write(data.as_bytes())
    }

    pub fn resize(&self, id: u32, columns: u16, rows: u16) -> Result<(), CockpitError> {
        let (columns, rows) = size(columns, rows)?;
        self.get(id)?.resize(columns, rows)
    }

    /// End this client. A number that was already replaced changes nothing.
    pub fn close(&self, id: u32) {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if current.as_ref().is_some_and(|(open, _)| *open == id) {
            if let Some((_, pty)) = current.take() {
                pty.close();
            }
        }
    }

    /// The page reloaded or the app is leaving: no client may survive it.
    pub fn close_all(&self) {
        let open = self
            .current
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some((_, pty)) = open {
            pty.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_bounded_and_unknown_sessions_are_closed() {
        for (columns, rows) in [(0, 24), (80, 0), (501, 24), (80, 301)] {
            assert_eq!(size(columns, rows), Err(CockpitError::Invalid));
        }
        let terminals = Terminals::default();
        assert_eq!(terminals.read(1), Err(CockpitError::Closed));
        assert_eq!(terminals.write(1, "x"), Err(CockpitError::Closed));
        assert_eq!(terminals.write(1, ""), Err(CockpitError::Invalid));
        terminals.close(1);
    }
}
