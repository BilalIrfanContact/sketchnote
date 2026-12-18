//! User settings from `$XDG_CONFIG_HOME/sketchnote/config.toml`, usually
//! `~/.config/sketchnote/config.toml`. Every key is optional and a missing file means
//! the defaults. It's read at the start of each build (and watched by the extension for
//! shortcut changes), so edits apply immediately without restarting.
//!
//!     transcriber = "local"   # "local" (on this machine) or "api" (a transcription API)
//!
//!     [local]
//!     model = "small-q8_0"    # whisper.cpp model, see transcribe::Model
//!
//!     [api]                   # any OpenAI-compatible server, see api.rs
//!     url = "https://api.groq.com/openai/v1"
//!     model = "whisper-large-v3-turbo"
//!
//!     [shortcuts]             # human style ("Alt+Shift+S", "F9") or GNOME ("<Alt><Shift>s")
//!     start = "Alt+Shift+S"   # start or finish a capture
//!     paste = "Alt+Shift+V"   # paste the latest capture any time
//!     draw = "Alt+D"          # toggle Draw / Interact mode while capturing
//!
//!     [capture]
//!     start_in_draw_mode = true

use std::path::PathBuf;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::fix::Fix;

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub transcriber: Transcriber,
    pub local: Local,
    pub api: Api,
    pub shortcuts: Shortcuts,
    pub capture: CaptureConfig,
}

#[derive(Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Transcriber {
    #[default]
    Local,
    Api,
}

/// The built-in transcriber.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Local {
    pub model: String,
}

impl Default for Local {
    fn default() -> Self {
        Local { model: "small-q8_0".into() }
    }
}

/// A transcription API. Groq by default: it's fast, cheap and returns word timings.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Api {
    pub url: String,
    pub model: String,
}

impl Default for Api {
    fn default() -> Self {
        Api { url: "https://api.groq.com/openai/v1".into(), model: "whisper-large-v3-turbo".into() }
    }
}

/// Global and capture hotkeys. Empty string disables a shortcut.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Shortcuts {
    pub start: String,
    pub paste: String,
    pub draw: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Shortcuts { start: "Alt+Shift+S".into(), paste: "Alt+Shift+V".into(), draw: "Alt+D".into() }
    }
}

/// Capture UX options read by the GNOME Shell extension.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CaptureConfig {
    pub start_in_draw_mode: bool,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        CaptureConfig { start_in_draw_mode: true }
    }
}

/// Normalized settings sent to the GNOME Shell extension over D-Bus.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ExtensionSettings {
    pub start: String,
    pub paste: String,
    pub draw: String,
    pub start_in_draw_mode: bool,
}

impl Config {
    /// Converts user-facing shortcut strings into GNOME accelerator format for the extension.
    pub fn extension_settings(&self) -> Result<ExtensionSettings> {
        Ok(ExtensionSettings {
            start: to_gnome_accel(&self.shortcuts.start)?,
            paste: to_gnome_accel(&self.shortcuts.paste)?,
            draw: to_gnome_accel(&self.shortcuts.draw)?,
            start_in_draw_mode: self.capture.start_in_draw_mode,
        })
    }
}

/// Turns a human-friendly shortcut like `"Alt+Shift+S"`, `"Ctrl+D"`, or `"F9"` into a
/// GNOME Shell accelerator (`"<Alt><Shift>s"`, `"<Control>d"`, `"F9"`). Already-formatted
/// GNOME accelerators (`"<Super>s"`) pass through untouched; an empty string disables it.
pub fn to_gnome_accel(raw: &str) -> Result<String> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with('<') {
        return Ok(s.into());
    }
    let parts: Vec<&str> = s.split('+').map(str::trim).collect();
    if parts.iter().any(|p| p.is_empty()) {
        Err(Fix(format!("Invalid shortcut \"{raw}\" in {}. Use e.g. \"Alt+Shift+S\" or \"F9\".", path().display())))?;
    }
    let (&key, mods) = parts.split_last().expect("non-empty split");
    let mut out = String::new();
    for &m in mods {
        let tag = match m.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => "<Control>",
            "alt" | "mod1" => "<Alt>",
            "shift" => "<Shift>",
            "super" | "meta" | "win" => "<Super>",
            _ => Err(Fix(format!(
                "Unknown modifier \"{m}\" in shortcut \"{raw}\" in {}. Use Ctrl, Alt, Shift, or Super.",
                path().display()
            )))?,
        };
        out.push_str(tag);
    }
    // Single ASCII letters are lowercase in GNOME accelerators; named keys (F9, Space, Tab) keep case.
    if let [b] = key.as_bytes()
        && b.is_ascii_alphabetic()
    {
        out.push(b.to_ascii_lowercase() as char);
    } else {
        out.push_str(key);
    }
    Ok(out)
}

pub fn path() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    base.join("sketchnote/config.toml")
}

pub fn load() -> Result<Config> {
    let path = path();
    match std::fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
        Ok(text) => parse(&text).map_err(|e| {
            Fix(format!("{} has a mistake: {}. Fix it, then retry.", path.display(), e.message().trim())).into()
        }),
    }
}

/// Sets the top-level `transcriber` in config.toml to `value`, keeping everything else.
pub fn set_transcriber(value: &str) -> Result<()> {
    let path = path();
    let text = match std::fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        result => result.with_context(|| format!("reading {}", path.display()))?,
    };
    let text = with_transcriber(&text, value);
    if parse(&text).is_err() {
        // Only hand-written `transcriber` lines (quoted key, multi-line string) get here.
        Err(Fix(format!(
            "Couldn't change the transcriber line in {}. Set transcriber = \"{value}\" there by hand.",
            path.display()
        )))?;
    }
    std::fs::create_dir_all(path.parent().unwrap())?;
    // Written beside it, then renamed over it, so a failed write can't lose the old file.
    let tmp = path.with_extension("toml.new");
    std::fs::write(&tmp, text)
        .and_then(|()| std::fs::rename(&tmp, &path))
        .with_context(|| format!("writing {}", path.display()))
}

/// `text` with its top-level `transcriber = …` line replaced, or added at the top.
fn with_transcriber(text: &str, value: &str) -> String {
    let line = format!("transcriber = \"{value}\"");
    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    let top_level = lines.iter().position(|l| l.trim_start().starts_with('[')).unwrap_or(lines.len());
    let is_key = |l: &str| l.split('=').next().is_some_and(|k| k.trim() == "transcriber");
    match lines[..top_level].iter().position(|l| is_key(l)) {
        Some(i) => lines[i] = line,
        None => lines.insert(0, line),
    }
    lines.join("\n") + "\n"
}

fn parse(text: &str) -> Result<Config, toml::de::Error> {
    toml::from_str(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_keys_use_defaults_and_typos_are_errors() {
        assert_eq!(parse("").unwrap().local.model, "small-q8_0");
        assert_eq!(parse("[local]\nmodel = \"large-v3-turbo-q8_0\"").unwrap().local.model, "large-v3-turbo-q8_0");
        assert!(parse("[local]\nmodle = \"tiny\"").is_err());
        let api = parse("transcriber = \"api\"\n[api]\nmodel = \"whisper-1\"").unwrap();
        assert_eq!(api.transcriber, Transcriber::Api);
        assert_eq!((api.api.url.as_str(), api.api.model.as_str()), ("https://api.groq.com/openai/v1", "whisper-1"));
    }

    #[test]
    fn shortcuts_normalize_human_and_gnome_formats() {
        assert_eq!(to_gnome_accel("Alt+Shift+S").unwrap(), "<Alt><Shift>s");
        assert_eq!(to_gnome_accel("Ctrl+Alt+D").unwrap(), "<Control><Alt>d");
        assert_eq!(to_gnome_accel("Super+S").unwrap(), "<Super>s");
        assert_eq!(to_gnome_accel("F9").unwrap(), "F9");
        assert_eq!(to_gnome_accel("<Alt><Shift>s").unwrap(), "<Alt><Shift>s");
        assert_eq!(to_gnome_accel("  ").unwrap(), "");
        assert!(to_gnome_accel("Alt+").is_err());
        assert!(to_gnome_accel("Hyper+S").is_err());

        let cfg = parse("[shortcuts]\nstart = \"F9\"\n[capture]\nstart_in_draw_mode = false\n").unwrap();
        assert_eq!(
            cfg.extension_settings().unwrap(),
            ExtensionSettings {
                start: "F9".into(),
                paste: "<Alt><Shift>v".into(),
                draw: "<Alt>d".into(),
                start_in_draw_mode: false,
            }
        );
    }

    #[test]
    fn setting_the_transcriber_keeps_the_rest_of_the_file() {
        assert_eq!(with_transcriber("", "api"), "transcriber = \"api\"\n");
        let file = "# mine\ntranscriber = \"api\"\n\n[api]\nmodel = \"whisper-large-v3\"";
        assert_eq!(
            with_transcriber(file, "local"),
            "# mine\ntranscriber = \"local\"\n\n[api]\nmodel = \"whisper-large-v3\"\n"
        );
        // Only top-level counts: a `transcriber` inside a table isn't the setting.
        assert_eq!(
            with_transcriber("[local]\nmodel = \"tiny\"", "api"),
            "transcriber = \"api\"\n[local]\nmodel = \"tiny\"\n"
        );
    }
}
