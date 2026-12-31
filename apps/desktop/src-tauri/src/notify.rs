//! macOS's own notifications, and the only calls to it that Rust cannot check. The official
//! Tauri plugin cannot replace, group or withdraw one there.

use std::sync::Once;

use block2::{DynBlock, RcBlock};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{AnyThread, DefinedClass, define_class, msg_send, sel};
use objc2_foundation::{NSArray, NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationDefaultActionIdentifier, UNNotificationInterruptionLevel,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use whatscli_bridge::Notice;

type Clicked = Box<dyn Fn(&str, &str) + Send + Sync>;

define_class!(
    // SAFETY: NSObject has no rules for its subclasses, and this one has no `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "WhatscliNotifications"]
    #[ivars = Clicked]
    struct Delegate;

    // SAFETY: NSObjectProtocol has no rules of its own.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: the signatures below are the protocol's, checked by objc2 in debug builds. The
    // system can call them on any thread, and the only state is `Send + Sync`.
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// Without this, nothing shows while the window has the keyboard.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _: &UNUserNotificationCenter,
            notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let content = notification.request().content();
            let sounds = content.sound().is_some();
            // Without a sound, only the level tells one to be seen from a silent change. Before
            // macOS 12 there is none, and it goes to the list alone.
            let shows = sounds
                || (content.respondsToSelector(sel!(interruptionLevel))
                    && content.interruptionLevel() != UNNotificationInterruptionLevel::Passive);
            let mut options = UNNotificationPresentationOptions::List;
            if shows {
                options |= UNNotificationPresentationOptions::Banner;
            }
            if sounds {
                options |= UNNotificationPresentationOptions::Sound;
            }
            done.call((options,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            // SAFETY: a constant of the framework, which is linked and loaded.
            let click = unsafe { UNNotificationDefaultActionIdentifier };
            let identifier = response.notification().request().identifier().to_string();
            if *response.actionIdentifier() == *click
                && let Some((account, chat)) = identifier.split_once(' ')
            {
                self.ivars()(account, chat);
            }
            done.call(());
        }
    }
);

/// One per chat, so a new one takes the place of the last. A number has no space.
fn identifier(account: &str, chat: &str) -> Retained<NSString> {
    NSString::from_str(&format!("{account} {chat}"))
}

/// The system's notifications for this app.
#[derive(Clone, Copy)]
pub struct Notifications(());

impl Notifications {
    /// `None` outside an `.app`, where the system ends a process that asks for notifications.
    /// Removes what an earlier run left behind. The person is asked for nothing yet.
    pub fn start(clicked: impl Fn(&str, &str) + Send + Sync + 'static) -> Option<Self> {
        if !NSBundle::mainBundle()
            .bundlePath()
            .to_string()
            .ends_with(".app")
        {
            return None;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let delegate = Delegate::alloc().set_ivars(Box::new(clicked) as Clicked);
        // SAFETY: `init` of NSObject, the class above it, takes nothing and always works.
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center does not keep it, and it is needed until the app ends.
        std::mem::forget(delegate);
        center.removeAllDeliveredNotifications();
        Some(Self(()))
    }

    /// Asks the person for permission, once there is an account to notify of. The system asks only
    /// the first time, and remembers the answer.
    pub fn ask(self) {
        static ASKED: Once = Once::new();
        ASKED.call_once(|| autoreleasepool(|_| Self::request()));
    }

    fn request() {
        // The number on the icon needs the permission too.
        let options = UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Sound
            | UNAuthorizationOptions::Badge;
        // Refused, the system itself drops what is shown.
        let answered = RcBlock::new(|_: Bool, _: *mut NSError| {});
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(options, &answered);
    }

    /// `account_name` tells accounts apart when there are several.
    pub fn show(self, notice: &Notice, account_name: Option<&str>) {
        // The threads that call this have no pool of their own, and would keep the text.
        autoreleasepool(|_| self.add(notice, account_name));
    }

    fn add(self, notice: &Notice, account_name: Option<&str>) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&notice.title));
        if let Some(name) = account_name {
            content.setSubtitle(&NSString::from_str(name));
        }
        content.setBody(&NSString::from_str(&notice.body));
        content.setThreadIdentifier(&NSString::from_str(&notice.account));
        if notice.sound {
            content.setSound(Some(&UNNotificationSound::defaultSound()));
        }
        if !notice.alert && content.respondsToSelector(sel!(setInterruptionLevel:)) {
            // Since macOS 12. Before, it changes with a banner, without a sound.
            content.setInterruptionLevel(UNNotificationInterruptionLevel::Passive);
        }
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &identifier(&notice.account, &notice.chat),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    }

    pub fn withdraw(self, account: &str, chat: &str) {
        autoreleasepool(|_| {
            let identifiers = NSArray::from_retained_slice(&[identifier(account, chat)]);
            let center = UNUserNotificationCenter::currentNotificationCenter();
            center.removePendingNotificationRequestsWithIdentifiers(&identifiers);
            center.removeDeliveredNotificationsWithIdentifiers(&identifiers);
        });
    }

    pub fn withdraw_all(self) {
        UNUserNotificationCenter::currentNotificationCenter().removeAllDeliveredNotifications();
    }
}
