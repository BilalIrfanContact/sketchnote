//! Turns a finished capture (events, snapshots and mic audio) into a bundle.
//!
//! Bundle layout (inside the capture's directory):
//!     audio.wav            microphone, 16 kHz mono
//!     shots/shot-NNN.png   raw screen snapshots taken during the capture
//!     frames-full/NN.png   full keyframe per mark, annotations burned in
//!     frames/frame-NN.png  the same keyframe cropped to the activity
//!     contact-sheet.png    cropped keyframes in rows of two, in order, with number badges
//!     summary.md           the notes that Ctrl+V / Alt+Shift+V paste
//!     sketchnote.json      capture data: timings, strokes, events, target, words, marks
//!     finish.json          what the extension sent on Finish, so a failed build can be retried
//!     error.txt            why the last build failed (removed once one succeeds)

use std::fs;
use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result};
use image::{DynamicImage, RgbaImage, imageops};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::capture::{Capture, Mark, Word};
use crate::draw::{Mapper, contact_sheet, crop_box, draw_mark};
use crate::fix::Fix;
use crate::notes;

/// Everything `build` needs besides the audio and snapshots, saved as `finish.json` on Finish.
#[derive(Serialize, Deserialize)]
pub struct Finished {
    pub capture: Capture,
    /// When the mic started (µs, monotonic).
    pub mic_t0: f64,
}

pub fn save_finished(dir: &Path, finished: &Finished) -> Result<()> {
    fs::write(dir.join("finish.json"), serde_json::to_string(finished)?)?;
    Ok(())
}

/// Writes the full bundle into `dir` from its `finish.json`, `audio.wav` and `shots/`.
/// Safe to run again after a failure: outputs are regenerated cleanly from the saved
/// inputs. Returns a warning for the user if it fell back to the local transcriber.
pub fn build(dir: &Path) -> Result<Option<String>> {
    let finished: Finished = serde_json::from_slice(&fs::read(dir.join("finish.json"))?)?;
    let (capture, audio_t0) = (&finished.capture, finished.mic_t0);
    let t0 = capture.t0;
    let audio_offset = (audio_t0 - t0) / 1e6;
    let duration = (capture.end - t0) / 1e6;

    // Check before transcribing, so this fails fast without an API call. Either no snapshot
    // could be saved, or an extension from before the last update sent the capture.
    let has_frames = capture.final_frame.is_some() || capture.events.iter().any(|e| e.frame.is_some());
    if !has_frames {
        Err(Fix("No screen pictures were saved for this capture. Check that the disk isn't full. If Sketchnote was just updated, log out and back in, then capture again.".into()))?;
    }

    let (words, warning) = crate::transcribe(&dir.join("audio.wav"))?;
    let words: Vec<Word> =
        words.into_iter().map(|w| Word { start: w.start + audio_offset, end: w.end + audio_offset, ..w }).collect();
    let notes = notes::make_notes(&capture.events, &words);

    fs::create_dir_all(dir.join("frames"))?;
    fs::create_dir_all(dir.join("frames-full"))?;
    let mut tiles = vec![];
    for mark in &notes.marks {
        let mut frame = load_frame(dir, mark, capture.final_frame.as_deref())?;
        let size = frame.dimensions();
        let map = Mapper::new(capture.area, size);
        draw_mark(&mut frame, mark, &map);
        let (x0, y0, x1, y1) = crop_box(mark, capture.area, capture.pill, &map, size);
        let tile = imageops::crop_imm(&frame, x0, y0, x1 - x0, y1 - y0).to_image();
        let name = format!("frame-{:02}.png", mark.n);
        save_rgb(&frame, &dir.join("frames-full").join(&name))?;
        save_rgb(&tile, &dir.join("frames").join(&name))?;
        tiles.push((mark.n, tile));
    }
    save_rgb(&contact_sheet(&tiles), &dir.join("contact-sheet.png"))?;

    fs::write(dir.join("summary.md"), notes::summary(&notes))?;
    let data = json!({
        "duration": duration, "area": capture.area,
        "target": notes::main_target(capture),
        "audio_offset": audio_offset, "events": capture.events, "words": words, "marks": notes.marks,
    });
    fs::write(dir.join("sketchnote.json"), serde_json::to_string_pretty(&data)?)?;
    Ok(warning)
}

/// Resolves a snapshot path relative to `dir`, rejecting absolute paths or `..` escapes.
fn resolve_frame(dir: &Path, mark: &Mark, fallback: Option<&str>) -> Result<PathBuf> {
    let rel = mark
        .event
        .frame
        .as_deref()
        .or(fallback)
        .ok_or_else(|| Fix("A screen snapshot for this capture is missing, so it can't be built.".into()))?;
    let p = Path::new(rel);
    if p.is_absolute() || p.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        anyhow::bail!("invalid snapshot path: {rel}");
    }
    Ok(dir.join(p))
}

fn load_frame(dir: &Path, mark: &Mark, fallback: Option<&str>) -> Result<RgbaImage> {
    let path = resolve_frame(dir, mark, fallback)?;
    if !path.exists() {
        Err(Fix("A screen snapshot for this capture is missing, so it can't be built.".into()))?;
    }
    Ok(image::open(&path).with_context(|| format!("reading {}", path.display()))?.to_rgba8())
}

/// PNGs without an alpha channel: smaller, and every pixel is opaque anyway.
fn save_rgb(img: &image::RgbaImage, path: &Path) -> Result<()> {
    DynamicImage::ImageRgba8(img.clone()).to_rgb8().save(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::{Event, Kind};

    fn mark_with_frame(frame: Option<&str>) -> Mark {
        let event = Event {
            t: 1.0,
            kind: Kind::Pin,
            t_end: None,
            points: vec![],
            x: Some(10.0),
            y: Some(10.0),
            window: None,
            frame: frame.map(String::from),
        };
        Mark { n: 1, t: 1.0, kind: Kind::Pin, event, text: String::new() }
    }

    #[test]
    fn resolve_frame_uses_event_shot_then_fallback_and_rejects_escapes() {
        let dir = Path::new("/tmp/cap.bundle");
        assert_eq!(
            resolve_frame(dir, &mark_with_frame(Some("shots/shot-001.png")), Some("shots/final.png")).unwrap(),
            dir.join("shots/shot-001.png")
        );
        assert_eq!(
            resolve_frame(dir, &mark_with_frame(None), Some("shots/final.png")).unwrap(),
            dir.join("shots/final.png")
        );
        assert!(resolve_frame(dir, &mark_with_frame(Some("../secret.png")), None).is_err());
        assert!(resolve_frame(dir, &mark_with_frame(Some("/etc/passwd")), None).is_err());
    }

    #[test]
    fn build_explains_what_to_do_when_capture_has_no_snapshots() {
        let dir = std::env::temp_dir().join(format!("sketchnote-old-capture-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        // Payload like the pre-snapshot extension used to send.
        fs::write(
            dir.join("finish.json"),
            r#"{"capture":{"t0":0,"end":1e6,"video_t0":0,"video":"x.webm","area":[0,0,100,100],"events":[]},"mic_t0":0}"#,
        )
        .unwrap();
        let err = build(&dir).unwrap_err();
        let _ = fs::remove_dir_all(&dir);
        assert!(crate::fix::known(&err).unwrap().contains("log out and back in"), "unexpected error: {err:#}");
    }
}
