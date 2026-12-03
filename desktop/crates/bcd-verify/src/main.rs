use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use bcd_verify::{verify, Verdict};
use serde::Deserialize;
use serde_json::value::RawValue;

const USAGE: &str = "Usage: bcd-verify [--key-file FILE] <EXPORT.json | VECTOR-DIR>";

#[derive(Deserialize)]
struct Vector {
    name: String,
    hmac_key: Option<String>,
    export: Box<RawValue>,
    expected: Verdict,
}

fn vectors(path: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    let mut paths = fs::read_dir(path)?
        .map(|entry| entry.map(|file| file.path()))
        .collect::<Result<Vec<_>, _>>()?;
    paths.retain(|path| path.extension() == Some(OsStr::new("json")));
    paths.sort();
    if paths.is_empty() {
        return Err("no JSON vectors in directory".into());
    }
    println!("vector\tRS-01 (Python)\tRust\tmatch");
    let mut all_match = true;
    for path in paths {
        let vector: Vector = serde_json::from_reader(File::open(&path)?)
            .map_err(|error| format!("{}: {error}", path.display()))?;
        let report = verify(
            Cursor::new(vector.export.get()),
            vector.hmac_key.as_deref().map(str::as_bytes),
        )
        .map_err(|error| format!("{}: {error}", path.display()))?;
        let [chain] = report.chains.as_slice() else {
            return Err(format!("{}: expected one chain", path.display()).into());
        };
        let matched = chain.verdict == vector.expected;
        println!(
            "{}\t{}\t{}\t{matched}",
            vector.name,
            serde_json::to_string(&vector.expected)?,
            serde_json::to_string(&chain.verdict)?,
        );
        all_match &= matched;
    }
    Ok(all_match)
}

fn run() -> Result<bool, Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let mut input = None;
    let mut key_file = None;
    let mut options = true;
    while let Some(arg) = args.next() {
        if options && (arg == "--help" || arg == "-h") {
            println!("{USAGE}");
            return Ok(true);
        }
        if options && arg == "--" {
            options = false;
        } else if options && arg == "--key-file" && key_file.is_none() {
            key_file = Some(PathBuf::from(
                args.next().ok_or("--key-file requires a path")?,
            ));
        } else if options && arg.to_string_lossy().starts_with('-') {
            return Err(format!("unexpected option {}", arg.to_string_lossy()).into());
        } else if input.replace(PathBuf::from(arg)).is_some() {
            return Err("expected one input path".into());
        }
    }
    let input = input.ok_or("missing input path")?;
    if input.metadata()?.is_dir() {
        if key_file.is_some() {
            return Err("vector directories supply their own test keys".into());
        }
        return vectors(&input);
    }
    let key = key_file.map(fs::read_to_string).transpose()?;
    let report = verify(File::open(&input)?, key.as_deref().map(str::as_bytes))
        .map_err(|error| format!("{}: {error}", input.display()))?;
    println!("{}", serde_json::to_string(&report)?);
    // RS-01 does not bind rows to the document's job_id, so this never changes the verdict.
    for chain in &report.chains {
        let other = chain.observed_job_id.as_ref();
        if chain.mixed_job_ids || other.is_some_and(|id| *id != chain.job_id) {
            eprintln!(
                "bcd-verify: warning: events carry a job_id other than {:?}; the exit code does not check job identity",
                chain.job_id
            );
        }
    }
    Ok(report.ok)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("bcd-verify: {error}\n{USAGE}");
            ExitCode::from(2)
        }
    }
}
