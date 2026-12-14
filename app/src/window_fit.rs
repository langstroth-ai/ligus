//! Keep the main window inside the screen it opens on.
//!
//! The window opens at 1280×832 (minimum 880×600, `tauri.conf.json`). On a
//! small screen (a 1366×768 laptop at 125% is about 1093×576 above the
//! taskbar) Windows creates it taller than the space it has, so its bottom
//! runs under the taskbar or off the screen. The page inside can't tell: it
//! thinks the whole window is visible, so a centred sheet fits without
//! scrolling while its buttons are out of sight. At launch the window is
//! shrunk (and moved) to fit the monitor's work area, and the minimum size
//! is lowered on a screen smaller than it.

use tauri::{Manager, PhysicalPosition, PhysicalSize};

/// A rectangle in physical pixels: position and size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// Where the window's outer frame should be so it fits `work`, or `None` when
/// it already does. Shrinks it to the work area at most, then moves it in.
pub(crate) fn fit(window: Rect, work: Rect) -> Option<Rect> {
    let w = window.w.min(work.w);
    let h = window.h.min(work.h);
    let max_x = work.x + (work.w - w) as i32;
    let max_y = work.y + (work.h - h) as i32;
    let x = window.x.clamp(work.x, max_x);
    let y = window.y.clamp(work.y, max_y);
    let out = Rect { x, y, w, h };
    (out != window).then_some(out)
}

/// The minimum inner size (logical) that a work area of `work` (physical, at
/// `scale`) can hold: the configured one, or less on a smaller screen.
pub(crate) fn min_size(configured: (f64, f64), work: Rect, frame: (u32, u32), scale: f64) -> (f64, f64) {
    let room_w = work.w.saturating_sub(frame.0) as f64 / scale;
    let room_h = work.h.saturating_sub(frame.1) as f64 / scale;
    (configured.0.min(room_w).floor(), configured.1.min(room_h).floor())
}

/// The minimum size `tauri.conf.json` gives the main window.
const MIN: (f64, f64) = (880.0, 600.0);

/// Fit the main window to its monitor's work area. Best effort: any call the
/// platform refuses leaves the window as it was.
pub(crate) fn fit_main_window(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    let (Ok(Some(monitor)), Ok(pos), Ok(outer), Ok(inner), Ok(scale)) =
        (win.current_monitor(), win.outer_position(), win.outer_size(), win.inner_size(), win.scale_factor())
    else {
        return;
    };
    let area = monitor.work_area();
    let work = Rect { x: area.position.x, y: area.position.y, w: area.size.width, h: area.size.height };
    if work.w == 0 || work.h == 0 {
        return;
    }
    let frame = (outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height));
    let (min_w, min_h) = min_size(MIN, work, frame, scale);
    if (min_w, min_h) != MIN {
        let _ = win.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    }
    let Some(to) = fit(Rect { x: pos.x, y: pos.y, w: outer.width, h: outer.height }, work) else { return };
    tracing::info!(target: "startup", ?work, ?to, "the window was larger than the screen: fitted it");
    let _ = win.set_size(PhysicalSize::new(to.w.saturating_sub(frame.0), to.h.saturating_sub(frame.1)));
    let _ = win.set_position(PhysicalPosition::new(to.x, to.y));
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Rect = Rect { x: 0, y: 0, w: 1366, h: 720 }; // 1366×768 with a 48 px taskbar

    #[test]
    fn a_window_that_fits_is_left_alone() {
        let win = Rect { x: 40, y: 30, w: 1200, h: 650 };
        assert_eq!(fit(win, LAPTOP), None);
    }

    #[test]
    fn a_window_taller_than_the_screen_shrinks_and_moves_in() {
        // 1280×832 logical at 100%, placed by Windows a little down the screen.
        let win = Rect { x: 26, y: 26, w: 1296, h: 871 };
        assert_eq!(fit(win, LAPTOP), Some(Rect { x: 26, y: 0, w: 1296, h: 720 }));
        // At 125%, wider than the screen too.
        let win = Rect { x: 26, y: 26, w: 1620, h: 1088 };
        assert_eq!(fit(win, LAPTOP), Some(Rect { x: 0, y: 0, w: 1366, h: 720 }));
    }

    #[test]
    fn a_window_hanging_off_the_bottom_moves_up() {
        let win = Rect { x: 100, y: 400, w: 1000, h: 600 };
        assert_eq!(fit(win, LAPTOP), Some(Rect { x: 100, y: 120, w: 1000, h: 600 }));
    }

    #[test]
    fn a_second_monitor_keeps_its_offset() {
        let work = Rect { x: -1920, y: 0, w: 1920, h: 1040 };
        let win = Rect { x: -100, y: 0, w: 1296, h: 871 };
        assert_eq!(fit(win, work), Some(Rect { x: -1296, y: 0, w: 1296, h: 871 }));
    }

    #[test]
    fn the_minimum_size_drops_only_on_a_small_screen() {
        // 1366×768 at 125%: 576 logical px above the taskbar, minus the title bar.
        let small = Rect { x: 0, y: 0, w: 1366, h: 720 };
        assert_eq!(min_size(MIN, small, (16, 39), 1.25), (880.0, 544.0));
        let big = Rect { x: 0, y: 0, w: 2560, h: 1400 };
        assert_eq!(min_size(MIN, big, (16, 39), 1.0), MIN);
    }
}
