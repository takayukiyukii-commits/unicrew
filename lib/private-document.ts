// 開いている資料の入力欄と、同じ画面に出る一回限りの確認を結ぶ。値を保管する場所は作らない。
type Unlock = (password: string) => void;
const locked = new Map<HTMLFormElement, Unlock>();
export function registerLockedPdf(field: HTMLFormElement, submit: Unlock) {
  locked.set(field, submit);
  return () => { if (locked.get(field) === submit) locked.delete(field); };
}

export function currentLockedPdf() {
  const visible = [...locked].filter(([form]) => form.ownerDocument === document && form.isConnected &&
    form.getClientRects().length && getComputedStyle(form).visibility === "visible" &&
    !form.closest('[hidden],[aria-hidden="true"]'));
  return visible.length === 1 ? visible[0][1] : undefined;
}
