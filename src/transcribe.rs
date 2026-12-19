//! Local speech-to-text with word timestamps (whisper.cpp through whisper-rs).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use whisper_rs::{
    DtwMode, DtwModelPreset, DtwParameters, FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters,
    WhisperVadContext, WhisperVadContextParams, WhisperVadParams,
};

use crate::capture::Word;
use crate::fix::Fix;

/// Silero voice detector; cuts silent stretches so Whisper doesn't hallucinate in them.
const VAD_MODEL: &str = "ggml-silero-v5.1.2.bin";
const VAD_URL: &str = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin";

/// How long a loaded local Whisper model stays warm in RAM after its last capture.
pub const MODEL_IDLE_TTL: Duration = Duration::from_secs(10 * 60);

/// Holds at most one loaded model in RAM and drops it once it sits unused for `MODEL_IDLE_TTL`.
struct ModelCache<T> {
    inner: Mutex<Option<Cached<T>>>,
}

struct Cached<T> {
    name: String,
    value: T,
    last_used: Instant,
}

impl<T> ModelCache<T> {
    const fn new() -> Self {
        Self { inner: Mutex::new(None) }
    }

    /// Runs `use_model` with the cached model for `name`, loading it on a miss or model change.
    /// Drops any previous model before loading a new one so two models aren't in RAM at once.
    fn with_model<R>(
        &self,
        name: &str,
        now: impl Fn() -> Instant,
        load: impl FnOnce() -> Result<T>,
        use_model: impl FnOnce(&T) -> Result<R>,
    ) -> Result<R> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_none_or(|c| c.name != name) {
            *guard = None;
            let value = load()?;
            *guard = Some(Cached { name: name.into(), value, last_used: now() });
        }
        let cached = guard.as_mut().unwrap();
        let result = use_model(&cached.value);
        cached.last_used = now();
        result
    }

    /// Drops the cached model if it hasn't been used for `ttl`. Skips quietly while in use.
    fn evict_if_idle(&self, now: Instant, ttl: Duration) -> bool {
        let Ok(mut guard) = self.inner.try_lock() else { return false };
        if guard.as_ref().is_some_and(|c| now.saturating_duration_since(c.last_used) >= ttl) {
            *guard = None;
            return true;
        }
        false
    }
}

static MODEL_CACHE: ModelCache<WhisperContext> = ModelCache::new();

/// Unloads the cached local Whisper model if it has been idle for `MODEL_IDLE_TTL`.
pub fn evict_idle_model() -> bool {
    MODEL_CACHE.evict_if_idle(Instant::now(), MODEL_IDLE_TTL)
}

/// Shown to Whisper as earlier speech: it copies its casing and punctuation.
pub const PROMPT: &str = "Okay, so here's the bug. This button should open the settings page.";

pub fn models_dir() -> PathBuf {
    crate::data_dir().join("models")
}

/// A whisper.cpp model, named as in its file `ggml-<name>.bin`: a size (`tiny`, `base`,
/// `small`, `medium`, `large-v3`, `large-v3-turbo`), then optionally `.en` for an
/// English-only model and `-q5_0` / `-q5_1` / `-q8_0` for a smaller quantized file.
/// Bigger is more accurate and slower.
pub struct Model {
    name: String,
    preset: DtwModelPreset,
}

impl Model {
    pub fn parse(name: &str) -> Result<Model> {
        let unknown = |hint: String| -> anyhow::Error {
            Fix(format!(
                "\"{name}\" in {} isn't a speech model Sketchnote knows. {hint} Fix it, then retry.",
                crate::config::path().display()
            ))
            .into()
        };
        let (size, quant) = name.split_once("-q").map_or((name, ""), |(size, q)| (size, q));
        // The quantized files published upstream for each size.
        let (preset, quants): (_, &[&str]) = match size {
            "tiny" => (DtwModelPreset::Tiny, &["5_1", "8_0"]),
            "tiny.en" => (DtwModelPreset::TinyEn, &["5_1", "8_0"]),
            "base" => (DtwModelPreset::Base, &["5_1", "8_0"]),
            "base.en" => (DtwModelPreset::BaseEn, &["5_1", "8_0"]),
            "small" => (DtwModelPreset::Small, &["5_1", "8_0"]),
            "small.en" => (DtwModelPreset::SmallEn, &["5_1", "8_0"]),
            "medium" => (DtwModelPreset::Medium, &["5_0", "8_0"]),
            "medium.en" => (DtwModelPreset::MediumEn, &["5_0", "8_0"]),
            "large-v3" => (DtwModelPreset::LargeV3, &["5_0"]),
            "large-v3-turbo" => (DtwModelPreset::LargeV3Turbo, &["5_0", "8_0"]),
            _ => Err(unknown(
                "Use tiny, base, small, medium, large-v3 or large-v3-turbo, optionally with .en (not for large) and a -q suffix."
                    .into(),
            ))?,
        };
        if !quant.is_empty() && !quants.contains(&quant) {
            let names: Vec<_> = quants.iter().map(|q| format!("{size}-q{q}")).collect();
            Err(unknown(format!("{size} comes as {size} or {}.", names.join(" or "))))?;
        }
        Ok(Model { name: name.into(), preset })
    }

    fn file(&self) -> PathBuf {
        models_dir().join(format!("ggml-{}.bin", self.name))
    }

    fn url(&self) -> String {
        format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{}.bin", self.name)
    }
}

/// Downloads `model` and the voice detector, unless they're already there.
pub fn download(model: &Model) -> Result<()> {
    std::fs::create_dir_all(models_dir())?;
    let model_name = format!("the speech model ({})", model.name);
    let models = [
        (model_name.as_str(), model.file(), model.url()),
        ("the voice detector", models_dir().join(VAD_MODEL), VAD_URL.into()),
    ];
    for (what, file, url) in models {
        if file.exists() {
            continue;
        }
        eprintln!("Downloading {what}"); // the URL only shows up if it fails
        let part = file.with_extension("part");
        let ok = std::process::Command::new("curl")
            .args(["-fL", "--progress-bar", "-o"])
            .arg(&part)
            .arg(&url)
            .status()
            .context("running curl")?
            .success();
        ensure!(ok, "downloading {url} failed");
        std::fs::rename(&part, &file)?;
    }
    Ok(())
}

/// The stretches of a 16 kHz mono s16 WAV where someone is speaking, as (start, end)
/// seconds, found by the voice detector.
pub fn speech(wav: &Path) -> Result<Vec<(f64, f64)>> {
    speech_in(&read_wav(wav)?)
}

/// `speech`, for audio that's already read.
fn speech_in(audio: &[f32]) -> Result<Vec<(f64, f64)>> {
    let vad = models_dir().join(VAD_MODEL);
    if !vad.exists() {
        Err(Fix(
            "The voice detector model is missing. Run `sketchnote download-model` to download it, then retry.".into()
        ))?;
    }
    whisper_rs::install_logging_hooks();
    let mut ctx = WhisperVadContext::new(vad.to_str().context("VAD model path")?, WhisperVadContextParams::new())?;
    let found = ctx.segments_from_samples(WhisperVadParams::new(), audio)?;
    let secs = |cs: Option<f32>| cs.unwrap_or(0.0) as f64 / 100.0; // centiseconds -> s
    Ok((0..found.num_segments())
        .map(|i| (secs(found.get_segment_start_timestamp(i)), secs(found.get_segment_end_timestamp(i))))
        .collect())
}

/// `words` moved onto the `speech` they belong to: each goes to the stretch of speech it
/// overlaps most and is trimmed to it. Some APIs stretch words over the silence around
/// them, which hides the pauses the notes split at; this brings them back. A word that
/// overlaps no speech keeps its times.
pub fn fit_to_speech(words: Vec<Word>, speech: &[(f64, f64)]) -> Vec<Word> {
    words
        .into_iter()
        .map(|w| {
            let overlap = |&(s, e): &(f64, f64)| w.end.min(e) - w.start.max(s);
            match speech.iter().max_by(|a, b| overlap(a).total_cmp(&overlap(b))) {
                Some(&(s, e)) if overlap(&(s, e)) > 0.0 => Word { start: w.start.max(s), end: w.end.min(e), ..w },
                _ => w,
            }
        })
        .collect()
}

/// Whether there is any speech at all. Listens piece by piece and stops at the first one
/// with speech, so it takes almost no time for someone who starts talking right away.
fn anyone_spoke(audio: &[f32]) -> Result<bool> {
    const PIECE: usize = 10 * 16000;
    const OVERLAP: usize = 16000; // a word cut in half by one piece is whole in the next
    for start in (0..audio.len()).step_by(PIECE - OVERLAP) {
        let end = (start + PIECE).min(audio.len());
        if !speech_in(&audio[start..end])?.is_empty() {
            return Ok(true);
        }
        if end == audio.len() {
            break;
        }
    }
    Ok(false)
}

/// Words with start/end seconds from a 16 kHz mono s16 WAV.
pub fn words(wav: &Path, model: &Model) -> Result<Vec<Word>> {
    let audio = read_wav(wav)?;
    if audio.len() < 1600 {
        return Ok(vec![]); // under 0.1 s: nothing to say
    }
    let vad = models_dir().join(VAD_MODEL);
    if !model.file().exists() || !vad.exists() {
        Err(Fix(format!(
            "The speech model {} isn't downloaded yet. Run `sketchnote download-model` to download it, then retry.",
            model.name
        )))?;
    }
    if !anyone_spoke(&audio)? {
        return Ok(vec![]); // whisper would take seconds to find no words either
    }
    let model_file = model.file();
    whisper_rs::install_logging_hooks(); // keep whisper.cpp's chatter out of the journal
    let load = || {
        // DTW timestamps: much closer to when each word was actually said than whisper's own.
        let mut cp = WhisperContextParameters::default();
        cp.dtw_parameters(DtwParameters {
            mode: DtwMode::ModelPreset { model_preset: model.preset.clone() },
            ..DtwParameters::default()
        });
        WhisperContext::new_with_params(&model_file, cp).with_context(|| format!("loading {}", model_file.display()))
    };
    let mut words = vec![];
    MODEL_CACHE.with_model(&model.name, Instant::now, load, |ctx| {
        let mut state = ctx.create_state()?;

        // Greedy + English: on real captures this was faster than beam search, kept punctuation,
        // and auto-detect sometimes picked the wrong language and then looped.
        let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        p.set_language(Some("en"));
        // Whisper copies the style of the prompt: without one, casual speech often comes out
        // lowercase and unpunctuated, and it mishears more.
        p.set_initial_prompt(PROMPT);
        p.set_n_threads((std::thread::available_parallelism().map_or(2, |n| n.get()) / 2).max(1) as i32);
        // One segment per word gives each word its own timestamps.
        p.set_token_timestamps(true);
        p.set_max_len(1);
        p.set_split_on_word(true);
        p.set_vad_model_path(Some(vad.to_str().context("VAD model path")?));
        p.set_vad_params(WhisperVadParams::new());
        p.enable_vad(true);
        for quiet in [FullParams::set_print_progress, FullParams::set_print_realtime, FullParams::set_print_timestamps]
        {
            quiet(&mut p, false);
        }
        state.full(p, &audio)?;

        for i in 0..state.full_n_segments() {
            let seg = state.get_segment(i).context("segment")?;
            let text = seg.to_str_lossy()?;
            if text.trim().is_empty() {
                continue;
            }
            // The word starts at its first real (non-special) token's DTW time.
            let dtw = (0..seg.n_tokens())
                .filter_map(|t| seg.get_token(t))
                .find(|t| !t.to_str_lossy().is_ok_and(|s| s.starts_with("[_") || s.starts_with("<|")))
                .map(|t| t.token_data().t_dtw)
                .filter(|&t| t >= 0);
            let secs = |cs: i64| cs as f64 / 100.0; // centiseconds -> s
            let start = secs(dtw.unwrap_or(seg.start_timestamp()));
            words.push(Word { word: text.into_owned(), start, end: secs(seg.end_timestamp()).max(start) });
        }
        Ok(())
    })?;
    Ok(drop_sound_tags(words))
}

/// Drops whisper's non-speech tags like `[BLANK_AUDIO]`, `[wind blowing]` or `(laughs)`.
/// With one segment per word, a tag can arrive split over a few words. An opening bracket
/// that isn't closed within `MAX_TAG_WORDS`, or before the next opening bracket, is kept
/// as speech.
pub fn drop_sound_tags(words: Vec<Word>) -> Vec<Word> {
    const MAX_TAG_WORDS: usize = 6;
    let mut kept = vec![];
    let mut i = 0;
    while i < words.len() {
        let t = words[i].word.trim();
        let closer = match t.chars().next() {
            Some('[') => Some(']'),
            Some('(') => Some(')'),
            _ => None,
        };
        let opens = |w: &Word| w.word.trim_start().starts_with(['[', '(']);
        let end = closer.and_then(|c| {
            (i..words.len().min(i + MAX_TAG_WORDS))
                .take_while(|&j| j == i || !opens(&words[j]))
                .find(|&j| words[j].word.trim().ends_with(c))
        });
        match end {
            Some(j) => i = j + 1,
            None => {
                kept.push(words[i].clone());
                i += 1;
            }
        }
    }
    kept
}

fn read_wav(path: &Path) -> Result<Vec<f32>> {
    let mut wav = hound::WavReader::open(path).with_context(|| format!("reading {}", path.display()))?;
    let spec = wav.spec();
    ensure!(
        spec.sample_rate == 16000 && spec.channels == 1 && spec.bits_per_sample == 16,
        "expected 16 kHz mono s16 audio"
    );
    wav.samples::<i16>().map(|s| Ok(s? as f32 / 32768.0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_tags_are_dropped_even_when_split_over_words() {
        let words: Vec<Word> = [
            " [wind",
            " blowing]",
            " This",
            " is",
            " [MUSIC]",
            " fine",
            " (laughs)",
            " ok",
            " [so",
            " use",
            " [MUSIC]",
            " it",
            " [so",
        ]
        .iter()
        .map(|w| Word { word: w.to_string(), start: 0.0, end: 0.0 })
        .collect();
        let kept: Vec<_> = drop_sound_tags(words).into_iter().map(|w| w.word).collect();
        // An unclosed bracket stays, and doesn't swallow speech up to a later tag.
        assert_eq!(kept, [" This", " is", " fine", " ok", " [so", " use", " it", " [so"]);
    }

    #[test]
    fn stretched_words_move_onto_the_speech_they_belong_to() {
        // Groq's timings for "pause, then this" around a 3.5 s pause (a real capture).
        let w = |word: &str, start, end| Word { word: word.into(), start, end };
        let words =
            vec![w(" pause,", 3.98, 5.08), w(" then", 5.08, 8.24), w(" this", 8.24, 8.56), w(" hm", 20.0, 21.0)];
        let speech = [(3.43, 4.54), (8.07, 9.31)];
        let fitted: Vec<_> = fit_to_speech(words, &speech).into_iter().map(|w| (w.start, w.end)).collect();
        assert_eq!(fitted, [(3.98, 4.54), (8.07, 8.24), (8.24, 8.56), (20.0, 21.0)]);
    }

    #[test]
    fn model_cache_reuses_same_model_replaces_on_change_and_evicts_after_idle() {
        let cache = ModelCache::new();
        let mut loads = 0;
        let t0 = Instant::now();
        let ttl = Duration::from_secs(600);

        let v1 = cache
            .with_model(
                "base.en-q8_0",
                || t0,
                || {
                    loads += 1;
                    Ok(1)
                },
                |v| Ok(*v),
            )
            .unwrap();
        let v2 = cache
            .with_model(
                "base.en-q8_0",
                || t0,
                || {
                    loads += 1;
                    Ok(2)
                },
                |v| Ok(*v),
            )
            .unwrap();
        assert_eq!((v1, v2, loads), (1, 1, 1));

        // Switching models drops the previous one and loads the new one.
        let v3 = cache
            .with_model(
                "small-q8_0",
                || t0,
                || {
                    loads += 1;
                    Ok(3)
                },
                |v| Ok(*v),
            )
            .unwrap();
        assert_eq!((v3, loads), (3, 2));

        // Still warm before TTL; evicted once idle for TTL.
        assert!(!cache.evict_if_idle(t0 + Duration::from_secs(599), ttl));
        assert!(cache.evict_if_idle(t0 + Duration::from_secs(600), ttl));
        assert!(!cache.evict_if_idle(t0 + Duration::from_secs(601), ttl));

        // Next call after eviction loads fresh.
        let v4 = cache
            .with_model(
                "small-q8_0",
                || t0 + Duration::from_secs(605),
                || {
                    loads += 1;
                    Ok(4)
                },
                |v| Ok(*v),
            )
            .unwrap();
        assert_eq!((v4, loads), (4, 3));
    }

    #[test]
    fn model_names_map_to_files_and_unknown_ones_are_explained() {
        let m = Model::parse("large-v3-turbo-q8_0").unwrap();
        assert!(m.file().ends_with("ggml-large-v3-turbo-q8_0.bin"));
        assert!(matches!(m.preset, DtwModelPreset::LargeV3Turbo));
        assert!(matches!(Model::parse("tiny.en").unwrap().preset, DtwModelPreset::TinyEn));
        for bad in ["huge", "tiny-q8_O", "large-v3-q8_0", "small-q5_0"] {
            let e = Model::parse(bad).err().unwrap();
            assert!(crate::fix::known(&e).unwrap().starts_with(&format!("\"{bad}\" in ")), "{bad}");
        }
        let e = Model::parse("large-v3-q8_0").err().unwrap();
        assert!(crate::fix::known(&e).unwrap().contains("large-v3 comes as large-v3 or large-v3-q5_0."));
    }
}
