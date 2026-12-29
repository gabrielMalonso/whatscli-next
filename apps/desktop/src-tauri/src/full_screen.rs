//! When a window of macOS has really left full screen. tao says that it has as soon as it is asked
//! to, before anything moves.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};

/// Runs each time, on the main thread, until the app ends.
pub fn on_left(left: impl Fn() + 'static) {
    let name = NSString::from_str("NSWindowDidExitFullScreenNotification");
    let block = RcBlock::new(move |_: NonNull<NSNotification>| left());
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: without a queue the block runs where AppKit posts it, the main thread, which is also
    // where this one is.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(&name), None, None, &block)
    };
    std::mem::forget(observer);
}
