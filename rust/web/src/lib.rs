//! Capture state owned by one browser microphone track. Drop the whole
//! encoder on disconnect; never flush buffered speech into a new session.
use tui_voice_protocol::{encode, Reject, Stream, SAMPLE_RATE};

#[cfg(target_arch = "wasm32")]
mod app;

#[cfg(target_arch = "wasm32")]
mod browser {
    use super::*;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    pub struct VoiceEncoder(Capture);

    #[wasm_bindgen]
    impl VoiceEncoder {
        #[wasm_bindgen(constructor)]
        pub fn new(run: u64, turn: u64, rate: u32) -> Result<VoiceEncoder, JsValue> {
            Capture::new(Stream { run, turn }, rate)
                .map(VoiceEncoder)
                .ok_or_else(|| JsValue::from_str("Unsupported microphone rate"))
        }

        // At most one 20 ms packet per call, including a partial prior window.
        pub fn desktop(&mut self) {
            self.0.frame = tui_voice_protocol::MAX_SAMPLES;
        }

        pub fn push(&mut self, samples: &[f32]) -> Result<Vec<u8>, JsValue> {
            if samples.len() > FRAME {
                return Err(JsValue::from_str("Oversized microphone block"));
            }
            let mut packet = Vec::new();
            self.0
                .feed(samples, |bytes| {
                    packet = bytes;
                    Ok(())
                })
                .map_err(|_| JsValue::from_str("Capture ended"))?;
            Ok(packet)
        }

        pub fn finish(self) -> Result<Vec<u8>, JsValue> {
            self.0
                .finish()
                .map(Option::unwrap_or_default)
                .map_err(|_| JsValue::from_str("Capture ended"))
        }
    }
}

const FRAME: usize = SAMPLE_RATE / 50;

pub struct Capture {
    frame: usize,
    stream: Stream,
    sequence: u64,
    input_rate: u32,
    remaining: u32,
    sum: f64,
    samples: Vec<i16>,
}

impl Capture {
    pub fn new(stream: Stream, input_rate: u32) -> Option<Self> {
        (SAMPLE_RATE as u32..=192_000)
            .contains(&input_rate)
            .then(|| Self {
                frame: FRAME,
                stream,
                sequence: 0,
                input_rate,
                remaining: input_rate,
                sum: 0.0,
                samples: Vec::with_capacity(FRAME),
            })
    }

    // Integrate over each output sample window. Integer phase preserves
    // fractional boundaries at 44.1 kHz across arbitrary worklet callbacks.
    pub fn feed(
        &mut self,
        mono: &[f32],
        mut send: impl FnMut(Vec<u8>) -> Result<(), Reject>,
    ) -> Result<(), Reject> {
        for &sample in mono {
            let value = if sample.is_finite() {
                f64::from(sample.clamp(-1.0, 1.0))
            } else {
                0.0
            };
            let mut ticks = SAMPLE_RATE as u32;
            while ticks > 0 {
                let used = ticks.min(self.remaining);
                self.sum += value * f64::from(used);
                self.remaining -= used;
                ticks -= used;
                if self.remaining == 0 {
                    let scaled = self.sum * 32768.0 / f64::from(self.input_rate);
                    self.samples.push(scaled.round() as i16);
                    self.sum = 0.0;
                    self.remaining = self.input_rate;
                    if self.samples.len() == self.frame {
                        let packet = encode(self.stream, self.sequence, &self.samples)?;
                        self.samples.clear();
                        self.sequence = self.sequence.checked_add(1).ok_or(Reject::Sequence)?;
                        send(packet)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Explicit stop only. Consuming self prevents a second drain.
    pub fn finish(mut self) -> Result<Option<Vec<u8>>, Reject> {
        if self.remaining != self.input_rate {
            let width = self.input_rate - self.remaining;
            self.samples
                .push((self.sum * 32768.0 / f64::from(width)).round() as i16);
        }
        if self.samples.is_empty() {
            return Ok(None);
        }
        encode(self.stream, self.sequence, &self.samples).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tui_voice_protocol::Ingress;

    const ID: Stream = Stream { run: 5, turn: 9 };

    #[test]
    fn fractional_rate_and_callback_boundaries_preserve_duration() {
        for rate in [16_000, 44_100, 48_000, 96_000] {
            let mut input = Capture::new(ID, rate).unwrap();
            let mut rx = Ingress::new(1, ID);
            let mut count = 0;
            for chunk in vec![0.5; rate as usize].chunks(128) {
                input
                    .feed(chunk, |packet| {
                        let pcm = rx.accept(&1, &packet)?;
                        assert_eq!(pcm.len(), FRAME * 2);
                        assert!(pcm.as_chunks::<2>().0.iter().all(|s| *s == [0, 64]));
                        count += 1;
                        Ok(())
                    })
                    .unwrap();
            }
            assert_eq!(count, 50);
            assert_eq!(input.finish(), Ok(None));
        }
    }

    #[test]
    fn desktop_batches_without_losing_tail() {
        let mut input = Capture::new(ID, 24_000).unwrap();
        input.frame = tui_voice_protocol::MAX_SAMPLES;
        let mut rx = Ingress::new(1, ID);
        let mut sizes = Vec::new();
        for chunk in vec![0.5; 5040].chunks(128) {
            input
                .feed(chunk, |packet| {
                    sizes.push(rx.accept(&1, &packet)?.len());
                    Ok(())
                })
                .unwrap();
        }
        let tail = input.finish().unwrap().unwrap();
        sizes.push(rx.accept(&1, &tail).unwrap().len());
        assert_eq!(sizes, [3200, 3200, 320]);
    }

    #[test]
    fn stop_keeps_partial_audio_and_clips_invalid_samples() {
        let mut input = Capture::new(ID, 16_000).unwrap();
        input.feed(&[f32::NAN, -2.0, 2.0], |_| panic!()).unwrap();
        let tail = input.finish().unwrap().unwrap();
        let mut rx = Ingress::new(1, ID);
        assert_eq!(rx.accept(&1, &tail).unwrap(), &[0, 0, 0, 128, 255, 127]);
        assert!(Capture::new(ID, 0).is_none());
    }
}
