//! Frequency analysis matching the Web Audio `AnalyserNode` (getByteFrequencyData), so the
//! visualizer code in `src/lib/live-fx.ts` behaves the same as it did on browser audio:
//! Blackman window, real FFT, magnitude / N, per-bin smoothing over calls, then dB mapped to
//! bytes between `MIN_DB` and `MAX_DB`. See https://webaudio.github.io/web-audio-api/#AnalyserNode.

use std::sync::Arc;
use std::time::{Duration, Instant};

use realfft::{RealFftPlanner, RealToComplex};

/// Same settings the page used on its AnalyserNode.
pub const FFT_SIZE: usize = 256;
pub const SMOOTHING: f32 = 0.72;
const MIN_DB: f32 = -100.0;
const MAX_DB: f32 = -30.0;

pub struct Analyser {
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    smoothed: Vec<f32>,
    input: Vec<f32>,
    spectrum: Vec<realfft::num_complex::Complex<f32>>,
}

impl Analyser {
    pub fn new() -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
        let n = FFT_SIZE as f32;
        let window = (0..FFT_SIZE)
            .map(|i| {
                let x = std::f32::consts::TAU * i as f32 / n;
                0.42 - 0.5 * x.cos() + 0.08 * (2.0 * x).cos()
            })
            .collect();
        let input = fft.make_input_vec();
        let spectrum = fft.make_output_vec();
        Self { fft, window, smoothed: vec![0.0; FFT_SIZE / 2], input, spectrum }
    }

    /// `samples` = the latest `FFT_SIZE` mono samples, oldest first. Returns `FFT_SIZE / 2` bytes.
    pub fn byte_frequency_data(&mut self, samples: &[f32]) -> Vec<u8> {
        debug_assert_eq!(samples.len(), FFT_SIZE);
        for ((dst, s), w) in self.input.iter_mut().zip(samples).zip(&self.window) {
            *dst = s * w;
        }
        if self.fft.process(&mut self.input, &mut self.spectrum).is_err() {
            return vec![0; FFT_SIZE / 2];
        }
        let scale = 255.0 / (MAX_DB - MIN_DB);
        self.smoothed
            .iter_mut()
            .zip(&self.spectrum)
            .map(|(s, x)| {
                let magnitude = x.norm() / FFT_SIZE as f32;
                *s = SMOOTHING * *s + (1.0 - SMOOTHING) * magnitude;
                if !s.is_finite() {
                    *s = 0.0;
                }
                let db = 20.0 * s.max(f32::MIN_POSITIVE).log10();
                (scale * (db - MIN_DB)).floor().clamp(0.0, 255.0) as u8
            })
            .collect()
    }
}

/// Audio older than this reads as silence: backends stop delivering buffers when nothing plays
/// (WASAPI loopback) or while a stream reconnects, and the last sound must not stay frozen.
const STALE: Duration = Duration::from_millis(250);

/// The last `FFT_SIZE` mono samples of a stream.
pub struct SampleRing {
    buf: Vec<f32>,
    pos: usize,
    last_push: Option<Instant>,
}

impl SampleRing {
    pub fn new() -> Self {
        Self { buf: vec![0.0; FFT_SIZE], pos: 0, last_push: None }
    }

    pub fn push(&mut self, sample: f32) {
        self.buf[self.pos] = sample;
        self.pos = (self.pos + 1) % FFT_SIZE;
        self.last_push = Some(Instant::now());
    }

    /// Oldest first. Silence if nothing arrived recently.
    pub fn snapshot(&self) -> Vec<f32> {
        match self.last_push {
            Some(t) if t.elapsed() <= STALE => {}
            _ => return vec![0.0; FFT_SIZE],
        }
        let mut out = Vec::with_capacity(FFT_SIZE);
        out.extend_from_slice(&self.buf[self.pos..]);
        out.extend_from_slice(&self.buf[..self.pos]);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_is_all_zero() {
        let mut a = Analyser::new();
        assert!(a.byte_frequency_data(&[0.0; FFT_SIZE]).iter().all(|&b| b == 0));
    }

    #[test]
    fn sine_peaks_at_its_bin() {
        let bin = 20;
        let samples: Vec<f32> = (0..FFT_SIZE)
            // Quiet enough to stay inside the -100..-30 dB range (a loud one saturates a few bins at 255).
            .map(|i| (std::f32::consts::TAU * bin as f32 * i as f32 / FFT_SIZE as f32).sin() * 0.01)
            .collect();
        let mut a = Analyser::new();
        let mut bytes = Vec::new();
        for _ in 0..30 {
            bytes = a.byte_frequency_data(&samples); // let smoothing settle
        }
        let peak = bytes.iter().enumerate().max_by_key(|(_, &b)| b).unwrap().0;
        assert_eq!(peak, bin);
        assert!((120..230).contains(&bytes[bin]), "about -54 dB maps to ~170: {}", bytes[bin]);
        assert!(bytes[bin + 10] < bytes[bin] / 2, "energy stays near its bin");
    }

    #[test]
    fn stale_ring_reads_as_silence() {
        let mut r = SampleRing::new();
        (0..FFT_SIZE).for_each(|_| r.push(0.5));
        assert!(r.snapshot().iter().all(|&s| s == 0.5));
        r.last_push = Some(Instant::now() - STALE * 2);
        assert!(r.snapshot().iter().all(|&s| s == 0.0));
    }

    #[test]
    fn ring_keeps_latest_in_order() {
        let mut r = SampleRing::new();
        for i in 0..(FFT_SIZE + 3) {
            r.push(i as f32);
        }
        let s = r.snapshot();
        assert_eq!(s[0], 3.0);
        assert_eq!(s[FFT_SIZE - 1], (FFT_SIZE + 2) as f32);
    }
}
