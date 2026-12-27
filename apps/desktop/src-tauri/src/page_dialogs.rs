//! `alert()`, `confirm()` and `prompt()` of the page on macOS. WebKit leaves them to the app, and wry does not implement
//! them: `confirm()` then answers "no" and shows nothing, so the page takes a refusal for the user's decision.

use block2::Block;
use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSTextField};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{WKFrameInfo, WKWebView};

/// Show a dialog and return whether the user chose OK. Escape cancels, because that button has the title "Cancel".
fn ask(message: &NSString, can_cancel: bool, input: Option<&NSTextField>) -> bool {
    // WebKit calls its delegate on the main thread only.
    let alert = NSAlert::new(MainThreadMarker::new().expect("a page dialog outside the main thread"));
    alert.setMessageText(message);
    alert.addButtonWithTitle(&NSString::from_str("OK"));
    if can_cancel {
        alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    }
    if let Some(input) = input {
        alert.setAccessoryView(Some(input));
        alert.layout();
        alert.window().makeFirstResponder(Some(input));
    }
    alert.runModal() == NSAlertFirstButtonReturn
}

unsafe extern "C-unwind" fn alert(_: &AnyObject, _: Sel, _: &WKWebView, message: &NSString, _: &WKFrameInfo, done: &Block<dyn Fn()>) {
    ask(message, false, None);
    done.call(());
}

unsafe extern "C-unwind" fn confirm(_: &AnyObject, _: Sel, _: &WKWebView, message: &NSString, _: &WKFrameInfo, done: &Block<dyn Fn(Bool)>) {
    done.call((Bool::new(ask(message, true, None)),));
}

unsafe extern "C-unwind" fn prompt(
    _: &AnyObject, _: Sel, _: &WKWebView, message: &NSString, default: Option<&NSString>, _: &WKFrameInfo, done: &Block<dyn Fn(*mut NSString)>,
) {
    let input = NSTextField::initWithFrame(
        NSTextField::alloc(MainThreadMarker::new().expect("a page dialog outside the main thread")),
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(300.0, 24.0)),
    );
    if let Some(default) = default {
        input.setStringValue(default);
    }
    let answer = ask(message, true, Some(&input)).then(|| input.stringValue());
    // No text means that the user cancelled.
    done.call((answer.as_ref().map_or(std::ptr::null_mut(), |text| Retained::as_ptr(text).cast_mut()),));
}

/// Add the dialogs to wry's delegate. Its other methods, such as the file picker, stay as they are.
pub fn install(webview: &tauri::webview::PlatformWebview) {
    // SAFETY: tauri calls this on the main thread with its live WKWebView. The signatures and type encodings are those of
    // WKUIDelegate. A method that the class has already is not replaced, so a wry that implements them wins.
    unsafe {
        let view: &WKWebView = &*webview.inner().cast();
        let Some(delegate) = view.UIDelegate() else { return };
        let object: &AnyObject = delegate.as_ref();
        let class = object.class() as *const AnyClass as *mut AnyClass;
        type Alert = unsafe extern "C-unwind" fn(&AnyObject, Sel, &WKWebView, &NSString, &WKFrameInfo, &Block<dyn Fn()>);
        type Confirm = unsafe extern "C-unwind" fn(&AnyObject, Sel, &WKWebView, &NSString, &WKFrameInfo, &Block<dyn Fn(Bool)>);
        type Prompt = unsafe extern "C-unwind" fn(&AnyObject, Sel, &WKWebView, &NSString, Option<&NSString>, &WKFrameInfo, &Block<dyn Fn(*mut NSString)>);
        let methods = [
            (sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:), std::mem::transmute::<Alert, Imp>(alert), c"v@:@@@@?"),
            (sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:), std::mem::transmute::<Confirm, Imp>(confirm), c"v@:@@@@?"),
            (sel!(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:), std::mem::transmute::<Prompt, Imp>(prompt), c"v@:@@@@@?"),
        ];
        for (selector, method, types) in methods {
            class_addMethod(class, selector, method, types.as_ptr());
        }
        // WebKit looks up which methods a delegate has when it is set, so set it again.
        view.setUIDelegate(None);
        view.setUIDelegate(Some(&delegate));
    }
}
