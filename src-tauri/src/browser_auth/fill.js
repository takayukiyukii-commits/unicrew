(([address, username, password]) => {
  // 事前に指定されたページ上の通常のログインフォームだけを扱う。
  // 送信、確認コード、パスキー、別ドメインの認証は本人に委ねる。
  try {
    if (window !== top || location.href !== address || document.visibilityState !== "visible") return false;
    const inputs = Array.from(document.querySelectorAll("input"));
    const passwords = inputs.filter(el => el.type === "password");
    if (passwords.length !== 1 || inputs.some(el => /new-password|one-time-code|webauthn/.test(el.autocomplete))) return false;
    const pass = passwords[0];
    const form = pass.form;
    if (!form || form.method !== "post" || (form.target && form.target !== "_self")
        || new URL(form.action, location.href).origin !== location.origin
        || Array.from(form.elements).some(el => el.hasAttribute("formaction") || el.hasAttribute("formtarget")
            || el.hasAttribute("formmethod"))) return false;
    const users = inputs.filter(el => el.form === form && (el.type === "email"
      || (el.type === "text" && (el.autocomplete === "username" || /^(email|username|login)$/i.test(el.name)))));
    if (users.length !== 1) return false;
    const user = users[0];
    const visible = el => {
      const style = getComputedStyle(el);
      return !el.disabled && !el.readOnly && !el.closest("[hidden],[inert],[aria-hidden=true]")
        && style.visibility === "visible" && style.opacity !== "0" && el.getClientRects().length > 0;
    };
    if (!visible(user) || !visible(pass) || pass.value) return false;
    // 取得前の点検と入力直前の点検に同じ規則を使う。点検には項目の値を渡さない。
    if (username === null && password === null) return true;
    if ((user.value && user.value !== username)
        || (pass.maxLength >= 0 && pass.maxLength < password.length)) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(user, username);
    set.call(pass, password);
    for (const el of [user, pass]) el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  } catch {
    return false;
  }
})
