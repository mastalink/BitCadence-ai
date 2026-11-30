use std::{
    ffi::OsStr,
    fs::File,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

use serde::Deserialize;

use crate::CockpitError;

const DEFAULT_SESSION: &str = "bitcadence";
const MAX_CONFIG: u64 = 64 * 1024;
const EXECUTABLE: &str = if cfg!(windows) { "herdr.exe" } else { "herdr" };

/// A resolved herdr executable and the named session to drive. The webview never sees the path.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Herdr {
    pub(crate) exe: PathBuf,
    pub(crate) session: String,
}

/// Only the two cockpit.toml keys the desktop needs; `[[pane]]` belongs to `mco.cockpit`.
#[derive(Default, Deserialize)]
struct CockpitFile {
    session: Option<String>,
    herdr: Option<String>,
}

fn read_config(mco: &Path) -> Result<CockpitFile, CockpitError> {
    let file = match File::open(mco.join("cockpit.toml")) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(CockpitFile::default()),
        Err(_) => return Err(CockpitError::Absent),
    };
    let mut document = String::new();
    file.take(MAX_CONFIG + 1)
        .read_to_string(&mut document)
        .map_err(|_| CockpitError::Absent)?;
    if document.len() as u64 > MAX_CONFIG {
        return Err(CockpitError::Absent);
    }
    toml::from_str(&document).map_err(|_| CockpitError::Absent)
}

/// A session name goes onto a command line, so it is a plain word.
fn valid_session(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

fn expand(value: &str, home: &Path) -> PathBuf {
    match value.strip_prefix('~') {
        Some("") => home.to_path_buf(),
        Some(rest) if rest.starts_with(['/', '\\']) => home.join(&rest[1..]),
        _ => PathBuf::from(value),
    }
}

/// A pinned path must be an existing absolute file. A relative one would depend on the current directory.
fn pinned(value: &str, home: &Path) -> Result<PathBuf, CockpitError> {
    let path = expand(value, home);
    if path.is_absolute() && path.is_file() {
        Ok(path)
    } else {
        Err(CockpitError::Absent)
    }
}

/// Relative PATH entries are skipped for the same reason.
fn on_path(path: Option<&OsStr>) -> Result<PathBuf, CockpitError> {
    path.into_iter()
        .flat_map(std::env::split_paths)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(EXECUTABLE))
        .find(|candidate| candidate.is_file())
        .ok_or(CockpitError::Absent)
}

impl Herdr {
    /// Resolve from this process's environment and the user's `~/.mco`.
    pub fn discover(home: &Path) -> Result<Self, CockpitError> {
        Self::resolve(
            home,
            std::env::var_os("BITCADENCE_HERDR").as_deref(),
            std::env::var_os("PATH").as_deref(),
        )
    }

    /// An explicitly pinned path that is missing is "absent": never a silent fallback to another herdr.
    fn resolve(
        home: &Path,
        variable: Option<&OsStr>,
        path: Option<&OsStr>,
    ) -> Result<Self, CockpitError> {
        let config = read_config(&home.join(".mco"))?;
        let session = config.session.unwrap_or_else(|| DEFAULT_SESSION.into());
        if !valid_session(&session) {
            return Err(CockpitError::Absent);
        }
        let variable = variable.filter(|value| !value.is_empty());
        let exe = match (variable, config.herdr.as_deref()) {
            (Some(value), _) => pinned(value.to_str().ok_or(CockpitError::Absent)?, home)?,
            (None, Some(value)) if !value.is_empty() => pinned(value, home)?,
            _ => on_path(path)?,
        };
        Ok(Self { exe, session })
    }

    pub fn session(&self) -> &str {
        &self.session
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn executable(directory: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(directory).unwrap();
        let path = directory.join(name);
        fs::write(&path, b"example").unwrap();
        path
    }

    #[test]
    fn herdr_comes_from_the_variable_then_config_then_path() {
        let temporary = tempfile::tempdir().unwrap();
        let home = temporary.path();
        let on_path = executable(&home.join("bin"), EXECUTABLE);
        let configured = executable(&home.join("tools"), "configured");
        let variable = executable(&home.join("tools"), "variable");
        let search = std::env::join_paths([home.join("empty"), home.join("bin")]).unwrap();

        let found = Herdr::resolve(home, None, Some(&search)).unwrap();
        assert_eq!((found.exe, found.session.as_str()), (on_path, "bitcadence"));

        fs::create_dir_all(home.join(".mco")).unwrap();
        fs::write(
            home.join(".mco/cockpit.toml"),
            "session = \"example\"\nherdr = \"~/tools/configured\"\n[[pane]]\nlabel = \"watcher\"\n",
        )
        .unwrap();
        let found = Herdr::resolve(home, None, Some(&search)).unwrap();
        assert_eq!((found.exe, found.session.as_str()), (configured, "example"));

        let found = Herdr::resolve(home, Some(variable.as_os_str()), Some(&search)).unwrap();
        assert_eq!(found.exe, variable);
    }

    #[test]
    fn a_missing_pin_or_bad_configuration_is_absent_without_fallback() {
        let temporary = tempfile::tempdir().unwrap();
        let home = temporary.path();
        executable(&home.join("bin"), EXECUTABLE);
        let search = std::env::join_paths([home.join("bin")]).unwrap();
        let absent = |variable: Option<&OsStr>| {
            assert_eq!(
                Herdr::resolve(home, variable, Some(&search)),
                Err(CockpitError::Absent)
            );
        };

        assert_eq!(Herdr::resolve(home, None, None), Err(CockpitError::Absent));
        absent(Some(home.join("missing").as_os_str()));
        absent(Some(home.join("bin").as_os_str()));
        absent(Some(OsStr::new(EXECUTABLE)));
        fs::create_dir_all(home.join(".mco")).unwrap();
        for config in [
            "herdr = \"~/missing\"",
            "session = \"--remote\"",
            "session = \"two words\"",
            "herdr = [",
        ] {
            fs::write(home.join(".mco/cockpit.toml"), config).unwrap();
            absent(None);
        }
    }

    #[test]
    fn relative_path_entries_are_never_searched() {
        assert_eq!(on_path(Some(OsStr::new("."))), Err(CockpitError::Absent));
    }
}
