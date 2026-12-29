import UIKit

/* Typing (js/ui.js editText, APLAndroid.typeText): tvOS's own keyboard, whole screen, with dictation and the keyboard of an
   iPhone nearby. What is typed reaches the page as it comes. */
final class Typing: NSObject, UITextFieldDelegate {
    private let field = UITextField(frame: CGRect(x: -900, y: 0, width: 600, height: 60))
    private(set) var on = false
    private var last = ""
    var typed: ((String) -> Void)?
    var ended: ((String) -> Void)?

    init(in view: UIView) {
        super.init()
        field.delegate = self
        field.returnKeyType = .done
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.addTarget(self, action: #selector(changed), for: .editingChanged)
        // (there only while it types: even off the screen it takes the focus at an arrow, and then every OK and Back)
        field.isHidden = true
        view.insertSubview(field, at: 0)
    }
    func start(_ value: String, kind: String) {
        field.isSecureTextEntry = kind == "secret"
        field.keyboardType = kind == "url" ? .URL : .default
        field.text = value
        last = value
        on = true
        field.isHidden = false
        field.becomeFirstResponder()
    }
    func stop() { on = false; field.resignFirstResponder(); field.isHidden = true }
    @objc private func changed() { if on { last = field.text ?? ""; typed?(last) } }
    func textFieldShouldReturn(_ f: UITextField) -> Bool { f.resignFirstResponder(); return true }
    // Done, or Back, which closes the keyboard: the text is kept, as on the other screens (tvOS puts the first one back)
    func textFieldDidEndEditing(_ f: UITextField) {
        f.isHidden = true
        guard on else { return }
        on = false
        ended?(last)
    }
}
