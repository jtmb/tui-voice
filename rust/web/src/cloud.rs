//! Standalone display-only WASM. One instance per canvas, no host imports.
use std::cell::RefCell;

const SIZE: usize = 112;
struct Cloud {
    grid: [f32; 4096],
    pixels: Vec<u8>,
    clock: f64,
    wind: f64,
    swell: f64,
    velocity: f64,
    reply: f64,
    input: f64,
    height: f64,
    turbulence: f64,
}

fn ease(x: f64) -> f64 {
    let x = x.clamp(0., 1.);
    x * x * (3. - 2. * x)
}

impl Cloud {
    fn new() -> Self {
        let mut seed = 451u32;
        Self {
            grid: std::array::from_fn(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                (seed as f64 / 2147483648. - 1.) as f32
            }),
            pixels: vec![255; SIZE * SIZE * 4],
            clock: 0.,
            wind: 0.,
            swell: 0.,
            velocity: 0.,
            reply: 0.,
            input: 0.,
            height: 0.,
            turbulence: 0.,
        }
    }
    fn noise(&self, x: f64, y: f64) -> f64 {
        let (i, j) = (x.floor() as i32, y.floor() as i32);
        let (u, v) = (ease(x - i as f64), ease(y - j as f64));
        let at = |a: i32, b: i32| self.grid[((b & 63) * 64 + (a & 63)) as usize] as f64;
        (1. - v) * ((1. - u) * at(i, j) + u * at(i + 1, j))
            + v * ((1. - u) * at(i, j + 1) + u * at(i + 1, j + 1))
    }
    fn paint(&mut self) {
        let w = self.wind;
        let angle = 0.56 * (w * 0.44 - 1.).sin() + 0.43 * (w * 0.72).sin() + 0.28 * (w * 0.2).sin();
        let (s, c) = angle.sin_cos();
        for n in 0..SIZE * SIZE {
            let x = (2 * (n % SIZE) + 1) as f64 / SIZE as f64 - 1.;
            let y = (2 * (n / SIZE) + 1) as f64 / SIZE as f64 - 1.;
            let (u, v) = (x * c + y * s, y * c - x * s);
            let (a, b) = (u + w * 0.25, v - w * 0.11);
            let edge = v - self.height
                + 0.11 * (4. * u + w).sin()
                + self.turbulence
                    * (self.noise(a * 3., b * 2.)
                        + 0.48 * self.noise(a * 8., b * 6.)
                        + 0.26 * self.noise(a * 17., b * 13.)
                        + 0.16 * self.noise(a * 39., b * 34.));
            let white = ease(0.52 + edge * 1.85);
            let haze = ease(1. - edge.abs() * 1.95);
            let light = ((v + 1.) * 0.55).clamp(0., 1.);
            let rgb = [
                37. + light * 43. + white * (154. - light * 36.) + haze * 37.,
                81. + light * 59. + white * (125. - light * 50.) + haze * 30.,
                219. + light * 22. + white * (34. - light * 19.) + haze * 12.,
            ];
            self.pixels[4 * n..4 * n + 3].copy_from_slice(&rgb.map(|x| x.round_ties_even() as u8));
        }
    }
}

thread_local! { static CLOUD: RefCell<Cloud> = RefCell::new(Cloud::new()); }

#[no_mangle]
pub extern "C" fn step(dt: f64, mic: f64, playing: u32, level: f64, rate: f64) -> f64 {
    CLOUD.with_borrow_mut(|m| {
        let dt = dt.clamp(0., 0.065);
        let level = level.clamp(0., 1.);
        let rate = if rate.is_nan() { 0.72 } else { rate };
        m.clock += dt;
        m.input += (mic.clamp(0., 1.) - m.input) * (1. - (-dt * 7.).exp());
        m.reply += ((playing != 0) as u8 as f64 - m.reply) * (1. - (-dt * 5.).exp());
        m.wind += dt * rate * (1. + m.input * 0.5 + m.reply * (1.6 + level * 1.8));
        let target = if playing != 0 {
            0.046 + 0.046 * level
        } else {
            0.
        };
        m.velocity += ((target - m.swell) * 55. - m.velocity * 7.) * dt;
        m.swell += m.velocity * dt;
        m.height =
            -0.12 + 0.46 * (0.42 * m.wind).sin() - 0.24 * (0.91 * m.wind).sin() + m.reply * 0.15;
        m.turbulence = 0.08 + 0.085 * m.input + 0.055 * m.reply;
        ((90. + 0.52 * (m.clock * 1.34).sin() + 90. * m.swell) / 99.).min(1.)
    })
}

#[no_mangle]
pub extern "C" fn paint() -> *const u8 {
    CLOUD.with_borrow_mut(|m| {
        m.paint();
        m.pixels.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn height() -> f64 {
    CLOUD.with_borrow(|m| m.height)
}
#[no_mangle]
pub extern "C" fn turbulence() -> f64 {
    CLOUD.with_borrow(|m| m.turbulence)
}
#[no_mangle]
pub extern "C" fn wind() -> f64 {
    CLOUD.with_borrow(|m| m.wind)
}
