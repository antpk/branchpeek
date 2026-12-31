//! The `branchpeek` command: its arguments. Unix only.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use branchpeek::server::client::Client;
use branchpeek::server::{self, Outcome};

const HELP: &str = "\
Usage: branchpeek [options] [folder]   open a folder and print its address
       branchpeek --click [folder]     the same, and count it as a click
       branchpeek url                  print the entrance address
       branchpeek button               print the values of the T3 Code action
       branchpeek status               say whether the server runs
       branchpeek stop                 stop the server
       branchpeek serve                run the server in the foreground
       branchpeek licenses             print the licence notices

Options:
  --port N     the server's port (or BRANCHPEEK_PORT); default 7420, 0 picks one
  --version
  --help

A folder named like a command can be given as ./stop.
";

/// The exit status of `serve` when another server is running.
const ALREADY_RUNNING: u8 = 3;

#[derive(Debug, PartialEq)]
enum Command {
    Open {
        folder: Option<OsString>,
        click: bool,
    },
    Url,
    Button,
    Status,
    Stop,
    Serve,
    Licences,
    Version,
    Help,
}

fn main() -> ExitCode {
    let (command, port) = match parse(std::env::args_os().skip(1)) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("branchpeek: {message}; see `branchpeek --help`");
            return ExitCode::from(2);
        }
    };
    run(command, port).unwrap_or_else(|e| {
        eprintln!("branchpeek: {e}");
        ExitCode::FAILURE
    })
}

fn parse(mut args: impl Iterator<Item = OsString>) -> Result<(Command, Option<u16>), String> {
    let mut port = None;
    let mut click = false;
    let mut word = None;
    while let Some(arg) = args.next() {
        match arg.as_bytes() {
            b"--help" | b"-h" => return Ok((Command::Help, None)),
            b"--version" => return Ok((Command::Version, None)),
            b"--click" => click = true,
            b"--port" => {
                let value = args.next().ok_or("--port needs a number")?;
                port = Some(parse_port("--port", &value)?);
            }
            [b'-', ..] => return Err(format!("unknown option {}", arg.display())),
            _ if word.is_none() => word = Some(arg),
            _ => return Err("only one folder can be given".into()),
        }
    }
    let command = match word.as_deref().map(OsStr::as_bytes) {
        Some(b"url") => Command::Url,
        Some(b"button") => Command::Button,
        Some(b"status") => Command::Status,
        Some(b"stop") => Command::Stop,
        Some(b"serve") => Command::Serve,
        Some(b"licenses") => Command::Licences,
        _ => Command::Open {
            folder: word,
            click,
        },
    };
    if click && !matches!(command, Command::Open { .. }) {
        return Err("--click goes with a folder".into());
    }
    Ok((command, port))
}

fn parse_port(name: &str, value: &OsStr) -> Result<u16, String> {
    value
        .to_str()
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| format!("{name} must be a number from 0 to 65535"))
}

fn run(command: Command, port: Option<u16>) -> io::Result<ExitCode> {
    match command {
        Command::Help => print!("{HELP}"),
        // Not `print!`, which panics when the reader, such as `head`, stops.
        Command::Licences => match io::stdout().write_all(branchpeek::NOTICES.as_bytes()) {
            Err(e) if e.kind() != io::ErrorKind::BrokenPipe => return Err(e),
            _ => {}
        },
        Command::Version => println!("branchpeek {}", env!("CARGO_PKG_VERSION")),
        Command::Open { folder, click } => {
            let folder = canonical(folder, click)?;
            println!("{}", client(port)?.open(&folder, click)?);
        }
        Command::Url => println!("{}", client(port)?.url()?),
        Command::Button => {
            let address = client(port)?.url()?;
            let command = action_command(&std::env::current_exe()?, address_port(&address)?)?;
            println!("Name:        Branchpeek");
            println!("Command:     {command}");
            println!("Preview URL: {address}");
            println!("Open preview automatically when this action runs: on");
            println!("Stop this action when the thread settles: off");
            eprintln!("branchpeek: the address is private, do not put it in a repository.");
        }
        Command::Status => {
            let client = client(port)?;
            let Some(server) = client.running()? else {
                println!("branchpeek is not running");
                return Ok(ExitCode::FAILURE);
            };
            let build = if client.same_build(&server) {
                ""
            } else {
                " (another build than this command)"
            };
            println!("branchpeek is running on port {}{build}", server.port);
            client.check_port(&server);
        }
        Command::Stop => {
            if !client(port)?.stop()? {
                eprintln!("branchpeek: no server is running");
            }
        }
        Command::Serve => {
            let port = asked_port(port)?.unwrap_or(server::client::DEFAULT_PORT);
            // SAFETY: this program has started no other thread.
            match unsafe { server::serve(port) }? {
                Outcome::AlreadyRunning => {
                    eprintln!("branchpeek: a server is already running");
                    return Ok(ExitCode::from(ALREADY_RUNNING));
                }
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// The port from `--port`, else from `BRANCHPEEK_PORT`.
fn asked_port(option: Option<u16>) -> io::Result<Option<u16>> {
    if option.is_some() {
        return Ok(option);
    }
    std::env::var_os("BRANCHPEEK_PORT")
        .filter(|value| !value.is_empty())
        .map(|value| parse_port("BRANCHPEEK_PORT", &value))
        .transpose()
        .map_err(io::Error::other)
}

fn client(port: Option<u16>) -> io::Result<Client> {
    Client::new(asked_port(port)?)
}

/// The canonical path of the folder to open. A click with none takes T3 Code's.
fn canonical(folder: Option<OsString>, click: bool) -> io::Result<PathBuf> {
    let from_t3 = || {
        ["T3CODE_WORKTREE_PATH", "T3CODE_PROJECT_ROOT"]
            .into_iter()
            .filter_map(std::env::var_os)
            .find(|value| !value.is_empty())
    };
    let folder = folder
        .or_else(|| click.then(from_t3).flatten())
        .unwrap_or_else(|| ".".into());
    let cannot =
        |e: io::Error| io::Error::new(e.kind(), format!("cannot open {}: {e}", folder.display()));
    let path = fs::canonicalize(&folder).map_err(cannot)?;
    if !path.is_dir() {
        return Err(io::Error::other(format!(
            "{} is not a folder",
            path.display()
        )));
    }
    Ok(path)
}

/// The port in an entrance address, which always begins `http://127.0.0.1:`.
fn address_port(address: &str) -> io::Result<u16> {
    let rest = address
        .strip_prefix("http://127.0.0.1:")
        .ok_or_else(|| io::Error::other(format!("the address is not this program's: {address}")))?;
    let (port, _) = rest
        .split_once('/')
        .ok_or_else(|| io::Error::other(format!("the address holds no port: {address}")))?;
    port.parse()
        .map_err(|_| io::Error::other(format!("the address holds no port: {address}")))
}

/// The T3 Code action's command: this program's own path in quotes, the port
/// when it is not the default, then `--click`. A path a shell would read
/// differently is refused instead of printed.
fn action_command(path: &Path, port: u16) -> io::Result<String> {
    let text = path.to_str().ok_or_else(|| {
        io::Error::other(format!(
            "cannot print the action: this program's path is not text: {}",
            path.display()
        ))
    })?;
    if text.contains(['"', '$', '`', '\\', '!']) || text.contains(char::is_control) {
        return Err(io::Error::other(format!(
            "cannot print the action: this program's path holds a character a shell reads differently: {text}"
        )));
    }
    let port = if port == server::client::DEFAULT_PORT {
        String::new()
    } else {
        format!(" --port {port}")
    };
    Ok(format!("\"{text}\"{port} --click"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(args: &[&str]) -> Result<(Command, Option<u16>), String> {
        parse(args.iter().map(OsString::from))
    }

    #[test]
    fn arguments_are_read_or_refused() {
        assert_eq!(
            parsed(&["--click", "--port", "0", "some-folder"]),
            Ok((
                Command::Open {
                    folder: Some("some-folder".into()),
                    click: true,
                },
                Some(0),
            ))
        );
        for args in [
            &["--click", "stop"][..],
            &["--click", "button"],
            &["one", "two"],
            &["--unknown"],
            &["--port"],
            &["--port", "65536"],
        ] {
            assert!(parsed(args).is_err(), "{args:?}");
        }
    }

    #[test]
    fn the_action_command_quotes_its_path() {
        let path = Path::new("/made/up/branchpeek");
        assert_eq!(
            action_command(path, server::client::DEFAULT_PORT).unwrap(),
            "\"/made/up/branchpeek\" --click"
        );
        assert_eq!(
            action_command(path, 7430).unwrap(),
            "\"/made/up/branchpeek\" --port 7430 --click"
        );
    }

    #[test]
    fn a_path_a_shell_would_read_differently_is_refused() {
        for path in [
            "/made/up/$branchpeek",
            "/made/up/`branchpeek`",
            "/made/up/br\"anchpeek",
            "/made/up/br\\anchpeek",
            "/made/up/branch!peek",
            "/made/up/branch\npeek",
        ] {
            assert!(
                action_command(Path::new(path), server::client::DEFAULT_PORT).is_err(),
                "{path}"
            );
        }
        // A path that is not text is refused as well.
        use std::os::unix::ffi::OsStringExt;
        let binary = OsString::from_vec(vec![b'/', 0xff]);
        assert!(action_command(Path::new(&binary), server::client::DEFAULT_PORT).is_err());
    }
}
