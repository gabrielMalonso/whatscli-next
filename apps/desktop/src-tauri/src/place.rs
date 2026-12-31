//! Where macOS runs the app from. Opened from its disk image, it would turn accounts on with a
//! Node.js that goes away as the image is ejected.

use std::ffi::CString;
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSApplication};
use objc2_foundation::NSString;

/// The disk image is read-only, and so is the place of a random name that macOS runs a downloaded
/// app from until Finder moves it ("App Translocation"). A disk that the person chose is not.
fn is_read_only(path: &Path) -> bool {
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut volume = MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the path ends in zero and lives through the call, which fills `volume` when it
    // answers 0. Only then is it read.
    unsafe {
        libc::statvfs(path.as_ptr(), volume.as_mut_ptr()) == 0
            && volume.assume_init().f_flag & libc::ST_RDONLY != 0
    }
}

/// Tells the person to move the app, when it is not where it can stay. It then must end, before it
/// reads or writes anything.
pub fn must_move() -> bool {
    let must = std::env::current_exe().is_ok_and(|path| is_read_only(&path));
    if must && let Some(thread) = MainThreadMarker::new() {
        // It may have been opened behind another app. Not with `rfd`, whose notice without a window
        // is of another program, without the name and the icon of the app.
        #[allow(deprecated, reason = "what replaces it only asks, and can be refused")]
        NSApplication::sharedApplication(thread).activateIgnoringOtherApps(true);
        let alert = NSAlert::new(thread);
        alert.setMessageText(&NSString::from_str("Arraste o WhatsNext para Aplicativos"));
        alert.setInformativeText(&NSString::from_str("Depois, abra por lá."));
        alert.runModal();
    }
    must
}
