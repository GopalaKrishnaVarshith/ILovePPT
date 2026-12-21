// Standalone proof of concept for benchmarking the JavaScript background kernel.
use std::cell::RefCell;

thread_local! {
    static PIXELS: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

// JavaScript writes the RGBA pixels before calling paint. The buffer may move on reserve.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    PIXELS.with(|pixels| {
        let mut pixels = pixels.borrow_mut();
        pixels.resize(length, 0);
        pixels.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn paint(
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    crop_width: usize,
    crop_height: usize,
    transition_top: usize,
    transition_bottom: usize,
    panel_bottom: usize,
    ribbon_top: usize,
    gutter1_left: usize,
    gutter1_right: usize,
    gutter2_left: usize,
    gutter2_right: usize,
    upper: usize,
    middle: usize,
    lower: usize,
    ribbon_bottom: usize,
    cx: usize,
    cy: usize,
    scale: f64,
) {
    PIXELS.with(|pixels| {
        let mut pixels = pixels.borrow_mut();
        let stride = width * 4;
        if pixels.len() != stride * height
            || left + crop_width > width
            || top + crop_height > height
            || !(top > upper && panel_bottom <= middle && middle < ribbon_top)
            || !(middle < ribbon_bottom && ribbon_bottom < lower && lower <= height)
            || !scale.is_finite()
            || scale <= 0.0
        {
            return;
        }

        let upper_offset = upper * stride;
        let middle_offset = middle * stride;
        for y in top..top + crop_height {
            let row = y * stride;
            if y < panel_bottom {
                let t = (y - upper) as f64 / (middle - upper) as f64;
                let keep_gutters = y < transition_top || y >= transition_bottom;
                for x in left..left + crop_width {
                    if keep_gutters
                        && ((gutter1_left..gutter1_right).contains(&x)
                            || (gutter2_left..gutter2_right).contains(&x))
                    {
                        continue;
                    }
                    let i = x * 4;
                    for c in 0..3 {
                        let upper = f64::from(pixels[upper_offset + i + c]);
                        let middle = f64::from(pixels[middle_offset + i + c]);
                        pixels[row + i + c] = (upper + (middle - upper) * t).round_ties_even() as u8;
                    }
                }
            } else if y >= ribbon_top {
                let dy = (y as f64 - cy as f64) / scale;
                let left_edge = 122.0 - (53.0 * 53.0 - dy * dy).max(0.0).sqrt();
                let fade = ((lower as f64 - y as f64) / (lower - ribbon_bottom) as f64)
                    .clamp(0.0, 1.0);
                let vertical = (y - middle) as f64 / (lower - middle) as f64;
                let wave_depth = (y - middle) as f64 / scale;
                let wave_edge = 35.0 + 1.05 * wave_depth + 0.002 * (wave_depth * wave_depth);
                let neutral = [245.0, 250.0, 254.0];
                let wave = [228.0, 243.0, 253.0];
                for x in left..left + crop_width {
                    let edge = ((x as f64 - cx as f64) / scale + 122.0 - left_edge + 10.0) / 10.0;
                    let strength = fade * edge.clamp(0.0, 1.0);
                    if strength == 0.0 {
                        continue;
                    }
                    let i = x * 4;
                    for c in 0..3 {
                        let mid = f64::from(pixels[middle_offset + i + c]);
                        let from = f64::from(pixels[row + i + c]);
                        let to = if x as f64 / scale < wave_edge {
                            wave[c]
                        } else {
                            mid + (neutral[c] - mid) * vertical
                        };
                        pixels[row + i + c] = (from + strength * (to - from)).round_ties_even() as u8;
                    }
                }
            }
        }
    });
}
