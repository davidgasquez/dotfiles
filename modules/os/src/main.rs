mod doctor;
mod upgrade;

use clap::{
    CommandFactory, Parser, Subcommand,
    error::{ContextKind, ContextValue},
};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::io::{self, Write};
use std::process::ExitCode;

pub(crate) const SCHEMA_VERSION: u32 = 1;

const GUIDE: &str = "Examples:
  os doctor                    Check health and coverage
  os doctor updates            Inspect deployment and the next automatic upgrade
  os doctor package t3code     Compare installed and running versions
  os upgrade --dry-run         Preview the merge with cached origin/main
  os upgrade                   Refresh all NixOS inputs in flake.lock
  os upgrade switch            Build, activate and verify the pinned system
  os upgrade switch --refresh  Refresh inputs and apply in one operation

Exit codes:
  0 OK    1 warning    2 failure or blocked    3 incomplete    64 usage
Warnings and failures take precedence over incomplete coverage.";

#[derive(Clone, Copy, clap::ValueEnum, PartialEq)]
enum Format {
    Text,
    Json,
}

#[derive(Parser)]
#[command(
    name = "os",
    version,
    about = "NixOS diagnostics and safe system upgrades",
    long_about = "Check NixOS health, refresh inputs and apply upgrades.
Use os upgrade --dry-run for a read-only preview.",
    color = clap::ColorChoice::Never, after_help = GUIDE
)]
struct Cli {
    /// Emit structured JSON output (and JSON errors on stderr)
    #[arg(long, global = true)]
    json: bool,
    /// Choose the output format
    #[arg(long, global = true, conflicts_with = "json", default_value = "text")]
    output: Format,
    /// Omit upgrade progress and diagnostic timing
    #[arg(short, long, global = true)]
    quiet: bool,
    #[command(subcommand)]
    cmd: Option<Action>,
}

#[derive(Subcommand)]
enum Action {
    /// Local diagnostics. Pass a group or check ID to inspect measurements
    #[command(override_help = doctor::HELP)]
    Doctor(doctor::Args),
    /// Refresh NixOS inputs, build or switch
    #[command(visible_alias = "update", override_help = upgrade::HELP)]
    Upgrade(upgrade::Args),
    /// Show JSON output fields
    Schema,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Status {
    Ok = 0,
    Warn = 1,
    Fail = 2,
    Gap = 3,
    Usage = 64,
}

impl Status {
    pub fn code(self) -> u8 {
        self as u8
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Ok => "OK",
            Self::Warn => "WARN",
            Self::Fail => "FAIL",
            Self::Gap => "INCOMPLETE",
            Self::Usage => "USAGE",
        }
    }

    pub fn token(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Warn => "warn",
            Self::Fail => "fail",
            Self::Gap => "gap",
            Self::Usage => "usage",
        }
    }
}

#[derive(Debug)]
pub(crate) struct CliError {
    pub status: Status,
    pub code: &'static str,
    pub message: String,
    pub valid_options: Vec<String>,
    pub hint: Option<String>,
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for CliError {}

impl CliError {
    pub fn new(status: Status, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            valid_options: Vec::new(),
            hint: None,
        }
    }

    pub fn usage(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(Status::Usage, code, message)
    }

    pub fn with_valid<I, S>(mut self, options: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.valid_options = options.into_iter().map(Into::into).collect();
        self
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn to_json_body(&self) -> Value {
        let mut obj = json!({
            "kind": self.status.token(),
            "code": self.code,
            "exit_code": self.status.code(),
            "message": self.message,
        });
        if !self.valid_options.is_empty() {
            obj["valid_options"] = json!(self.valid_options);
        }
        if let Some(hint) = &self.hint {
            obj["hint"] = json!(hint);
        }
        obj
    }

    pub fn render(&self, as_json: bool) -> String {
        if as_json {
            let envelope = json!({
                "schema_version": SCHEMA_VERSION,
                "error": self.to_json_body(),
            });
            format!("{envelope}\n")
        } else {
            let mut out = format!("error[{}]: {}\n", self.code, self.message);
            if !self.valid_options.is_empty() {
                writeln!(out, "  valid: {}", self.valid_options.join(", ")).unwrap();
            }
            if let Some(hint) = &self.hint {
                writeln!(out, "  hint: {hint}").unwrap();
            }
            out
        }
    }
}

pub(crate) enum Outcome {
    Stdout(Status, String),
    Error(CliError),
}

fn output_contract() -> Value {
    json!({
            "schema_version": SCHEMA_VERSION,
            "format": format!("os/v{SCHEMA_VERSION}"),
            "default_format": "concise_text",
            "fields": {
                "doctor": {"status":"string", "exit_code":"integer", "coverage":{"complete":"integer","total":"integer"}, "checks":[{"id":"string","status":"string","issues":"array"}]},
                "doctor list": {"groups":"array","checks":"array"},
                "upgrade": {"status":"string","exit_code":"integer","mode":["dry_run","execute"],"action":["refresh","source","build","switch"]},
                "error": {"error":{"kind":"string","code":"string","message":"string","exit_code":"integer"}},
            },
            "json_flag": "--json",
            "errors_stream": "stderr",
            "reports_stream": "stdout, including unhealthy checks and merge conflicts",
            "service_stdout": "Plain 'os upgrade source' and 'os upgrade build' print only the /nix/store path to stdout.",
            "share_privacy": "'os doctor share' redacts facts, measured fields, paths, timings, advice, and gap details in both text and JSON modes.",
    })
}

fn help_output(key: &str, text: String, as_json: bool) -> String {
    if as_json {
        let doc = json!({"schema_version": SCHEMA_VERSION, (key): text.trim_end()});
        format!("{doc}\n")
    } else {
        text
    }
}

fn json_requested_in_argv() -> bool {
    let mut previous_output = false;
    for arg in std::env::args_os().skip(1).take_while(|a| a != "--") {
        if arg == "--json" || arg == "--output=json" || (previous_output && arg == "json") {
            return true;
        }
        previous_output = arg == "--output";
    }
    false
}

fn clap_error_to_cli_error(err: &clap::Error) -> CliError {
    let rendered = err.render().to_string();
    let message = rendered
        .lines()
        .next()
        .unwrap_or("invalid arguments")
        .trim_start_matches("error: ")
        .to_owned();
    let mut valid = Vec::new();
    for (kind, val) in err.context() {
        if matches!(kind, ContextKind::ValidValue | ContextKind::ValidSubcommand) {
            match val {
                ContextValue::Strings(list) => valid.extend(list.iter().cloned()),
                ContextValue::String(s) => valid.push(s.clone()),
                _ => {}
            }
        }
    }
    let sub = std::env::args_os()
        .skip(1)
        .find(|a| !a.as_encoded_bytes().starts_with(b"-"));
    let cmd = Cli::command();
    let command = sub.as_ref().and_then(|s| cmd.find_subcommand(s));
    if valid.is_empty() && command.is_none() {
        valid.extend(cmd.get_subcommands().map(|c| c.get_name().to_owned()));
    }
    let hint = command.map_or_else(
        || "Run 'os --help' to see commands.".into(),
        |c| format!("Run 'os {} --help' for examples.", c.get_name()),
    );
    CliError::usage("invalid_arguments", message)
        .with_valid(valid)
        .with_hint(hint)
}

fn main() -> ExitCode {
    let args = match Cli::try_parse() {
        Ok(v) => v,
        Err(e) => {
            if !e.use_stderr() {
                let key = if e.kind() == clap::error::ErrorKind::DisplayVersion {
                    "version"
                } else {
                    "help"
                };
                let result = help_output(key, e.to_string(), json_requested_in_argv());
                return write_output(io::stdout().lock(), &result, Status::Ok);
            }
            let err = clap_error_to_cli_error(&e);
            let out = err.render(json_requested_in_argv());
            return write_output(io::stderr().lock(), &out, Status::Usage);
        }
    };
    let as_json = args.json || args.output == Format::Json;
    let outcome = match args.cmd {
        Some(Action::Doctor(opts)) => doctor::run(opts, as_json, args.quiet),
        Some(Action::Upgrade(opts)) => upgrade::run(opts, as_json, args.quiet),
        Some(Action::Schema) => Outcome::Stdout(Status::Ok, format!("{}\n", output_contract())),
        None => Outcome::Stdout(
            Status::Ok,
            help_output(
                "help",
                Cli::command().render_long_help().to_string(),
                as_json,
            ),
        ),
    };
    match outcome {
        Outcome::Stdout(status, output) => write_output(io::stdout().lock(), &output, status),
        Outcome::Error(err) => write_output(io::stderr().lock(), &err.render(as_json), err.status),
    }
}

fn write_output(mut stream: impl Write, text: &str, status: Status) -> ExitCode {
    match stream.write_all(text.as_bytes()) {
        Err(err) if err.kind() != io::ErrorKind::BrokenPipe => ExitCode::from(Status::Gap.code()),
        _ => ExitCode::from(status.code()),
    }
}
