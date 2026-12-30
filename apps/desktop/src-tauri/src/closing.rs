//! Ending the app. The person hears it once when something of theirs would be lost, and Cmd+Q, so
//! near to other keys, never ends it alone.

use std::sync::atomic::Ordering;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use whatscli_bridge::Bridge;

use crate::{Message, Shell};

/// How long a second request counts as the answer to a notice of what would be lost.
const LOSS: Duration = Duration::from_secs(10);
/// How long a second Cmd+Q goes with the first, when nothing would be lost, or not any more.
const TWICE: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, PartialEq)]
pub enum Asked {
    /// With the button of the window or an item of a menu, which nobody presses by accident.
    Click,
    #[cfg_attr(
        not(target_os = "macos"),
        allow(dead_code, reason = "elsewhere only the tests ask with it")
    )]
    Key,
}

/// When the person last heard that the app stays open, and whether that said what would be lost.
#[derive(Default)]
pub struct Warned(Mutex<Option<(Instant, bool)>>);

impl Warned {
    /// `tell` is false when there is nobody to say it: ending must still work.
    fn lets_end(&self, now: Instant, by: Asked, loses: bool, tell: impl FnOnce() -> bool) -> bool {
        let mut warned = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let answers = warned.is_some_and(|(at, told_loss)| {
            let answer = if told_loss && loses { LOSS } else { TWICE };
            // Who only heard to press again does not know yet that something would be lost.
            now.duration_since(at) < answer && (told_loss || !loses)
        });
        if answers || (by == Asked::Click && !loses) {
            return true;
        }
        *warned = Some((now, loses));
        !tell()
    }
}

/// Whether the app ends now. Otherwise the page says why not. The runtime finishes what it was
/// asked to do also without the app.
pub fn may_end(shell: &Shell, by: Asked) -> bool {
    let loses =
        shell.waiting.load(Ordering::Relaxed) || shell.bridge.as_ref().is_ok_and(Bridge::is_acting);
    shell.warned.lets_end(Instant::now(), by, loses, || {
        let r#type = "closing";
        let listener = shell.listener.lock();
        listener
            .as_ref()
            .is_some_and(|channel| channel.send(Message::Closing { r#type, loses }).is_ok())
    })
}

/// macOS ends the app at once with Cmd+Q and "Quit" of the menu, without asking it.
#[cfg(target_os = "macos")]
pub mod quit {
    use std::ptr::{NonNull, null_mut};

    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags};
    use tauri::menu::{MenuItem, MenuItemKind};
    use tauri::{AppHandle, Manager};

    use super::{Asked, may_end};
    use crate::{Shell, show};

    const QUIT: &str = "quit";

    fn end(app: &AppHandle, by: Asked) {
        let shell = app.try_state::<Shell>();
        if shell.is_none_or(|shell| may_end(&shell, by)) {
            app.exit(0);
        } else {
            // Without its window, nobody would see why.
            show(app);
        }
    }

    /// Cmd+Q and no other key with it, by the letter that the layout of the keyboard gives.
    fn is_quit(event: &NSEvent) -> bool {
        let with = NSEventModifierFlags::Command
            | NSEventModifierFlags::Shift
            | NSEventModifierFlags::Option
            | NSEventModifierFlags::Control;
        event.modifierFlags() & with == NSEventModifierFlags::Command
            && event
                .characters()
                .is_some_and(|key| key.to_string().eq_ignore_ascii_case("q"))
    }

    /// Takes the key before the menu does, which could not tell it from a click, and puts an item
    /// of the app in the place of "Quit". The Dock, the end of the session and the shutdown of the
    /// Mac use neither: they end the app at once, as before, so it never holds them.
    pub fn ask_first(app: &AppHandle) -> tauri::Result<()> {
        let handle = app.clone();
        let block = RcBlock::new(move |event: NonNull<NSEvent>| {
            // SAFETY: AppKit gives an event that lives for as long as this call.
            let key = unsafe { event.as_ref() };
            if !is_quit(key) {
                return event.as_ptr();
            }
            // Held down, it is still one press.
            if !key.isARepeat() {
                end(&handle, Asked::Key);
            }
            null_mut()
        });
        // SAFETY: the block returns the event it was given, or null, which ends it there.
        let monitor = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &block)
        };
        std::mem::forget(monitor);

        let menu = app.menu().map(|menu| menu.items()).transpose()?;
        let first = menu.and_then(|items| items.into_iter().next());
        // The last one of the menu of the app, in the menu that Tauri makes.
        if let Some(MenuItemKind::Submenu(own)) = first
            && let Some(MenuItemKind::Predefined(system)) = own.items()?.pop()
        {
            let item = MenuItem::with_id(app, QUIT, system.text()?, true, Some("Cmd+Q"))?;
            own.remove(&system)?;
            own.append(&item)?;
        }
        app.on_menu_event(|app, event| {
            if event.id() == QUIT {
                end(app, Asked::Click);
            }
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Asked::{Click, Key};
    use super::*;

    /// Asks at these seconds, and says for each whether the app ended and what the person heard:
    /// nothing, or whether something would be lost.
    fn play<const N: usize>(asks: [(f32, Asked, bool); N]) -> [(bool, Option<bool>); N] {
        let (warned, start) = (Warned::default(), Instant::now());
        asks.map(|(after, by, loses)| {
            let mut heard = None;
            let now = start + Duration::from_secs_f32(after);
            let ends = warned.lets_end(now, by, loses, || {
                heard = Some(loses);
                true
            });
            (ends, heard)
        })
    }
    const ENDS: (bool, Option<bool>) = (true, None);
    const AGAIN: (bool, Option<bool>) = (false, Some(false));
    const LOSES: (bool, Option<bool>) = (false, Some(true));

    #[test]
    fn the_key_ends_the_app_only_when_pressed_twice_in_a_row() {
        let asks = [0.0, 2.5, 4.0].map(|at| (at, Key, false));
        assert_eq!(play(asks), [AGAIN, AGAIN, ENDS]);
        // A click is meant, also after one key.
        assert_eq!(play([(0.0, Click, false)]), [ENDS]);
        assert_eq!(
            play([(0.0, Key, false), (5.0, Click, false)]),
            [AGAIN, ENDS]
        );
    }

    #[test]
    fn what_would_be_lost_is_said_once_whoever_asks() {
        for by in [Click, Key] {
            assert_eq!(play([(0.0, by, true), (9.0, by, true)]), [LOSES, ENDS]);
            assert_eq!(play([(0.0, by, true), (11.0, by, true)]), [LOSES, LOSES]);
        }
        // It began to wait between the two keys, and the first notice did not say so.
        let asks = [(0.0, Key, false), (1.0, Key, true), (2.0, Key, true)];
        assert_eq!(play(asks), [AGAIN, LOSES, ENDS]);
        // What was waiting left, and a key long after the notice is a first one again.
        let asks = [(0.0, Key, true), (3.0, Key, false), (4.0, Key, false)];
        assert_eq!(play(asks), [LOSES, AGAIN, ENDS]);
    }

    #[test]
    fn without_a_page_to_say_it_the_app_still_ends() {
        for (by, loses) in [(Click, true), (Key, true), (Key, false)] {
            assert!(Warned::default().lets_end(Instant::now(), by, loses, || false));
        }
    }
}
