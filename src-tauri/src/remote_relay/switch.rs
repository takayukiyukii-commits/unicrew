//! 門を開ける切り替え（段2 を、配布版で使えるようにするときの決まり）。
//!
//! 本人の確認後、app/managed.rs が照会前と応答時に呼ぶ。この版は許可先が空のため閉じたまま。
//! 配布版で線を始めてよいのは、下の 6 つが全部そろったときだけ。1 つでも欠ければ閉じる。
//!
//! | 順 | 条件 | 決める人 | 分かる場所 |
//! |---|---|---|---|
//! | 1 | この版に、行き先の範囲が入っている（`dest::RELAY_HOSTS` が空でない） | 版を出す側 | 手元（版そのもの） |
//! | 2 | 利用者が、設定で「使う」を選んでいる（既定は「使わない」） | 利用者 | 手元（設定） |
//! | 3 | UNIHUB にサインインしている | 利用者 | 手元 |
//! | 4 | 運営が受付を開けている | 運営 | 管理の返事 |
//! | 5 | 管理が渡した行き先が、1 の範囲の `wss://<名前>[:<番号>]/pc` | 運営 | 管理の返事 |
//! | 6 | 管理が PC の札を渡した | 運営 | 管理の返事 |
//!
//! - 1〜3 は手元だけで分かる。そろうまで、管理へは聞きに行かない（`may_ask`）。
//!   いまの配布版は 1 が欠けているので、この機能のための通信は起きない
//! - 4 は、版を出し直さずに閉じるための合図。管理の返事に乗せる
//! - 理由は 1 つだけ返す（上の順で、最初に欠けたもの）。行き先・札の値は、理由に入れない
//! - 組織の制限（遠隔の可否）は、ここの条件に入れない。線が無いと、制限が解けた知らせ（本人の部屋から線で届く）を
//!   受け取れないため。制限されている間は、PC 役が端末の接続を断る（`pc` に既にある動き）
//! - 開いている間に管理へ聞けなかったとき（通信が切れた・返事の形が違う）は、いまの線をそのままにする（`Keep`）。
//!   線の側の守り（PC の札の期限・本人の部屋との線が切れたら命令を受けない）は、別に効く
//! - 開発用の門（`gate`）とは別の入口。開発用の版で環境変数があるときは、これまでどおり `gate` だけが決める
use super::dest::{self, SecureDest};

/// 手元だけで分かること。
#[derive(Clone, Copy, Debug)]
pub struct Local<'a> {
    /// この版に入っている行き先の範囲（配布版では `dest::RELAY_HOSTS`）
    pub hosts: &'a [&'a str],
    /// 利用者の設定（既定は false）
    pub user_on: bool,
    /// UNIHUB にサインインしている
    pub signed_in: bool,
}

/// 管理の返事（形を確かめたあとのもの）。札の値は入れない。
#[derive(Clone, Copy, Debug)]
pub struct Answer<'a> {
    /// 運営が受付を開けている
    pub open: bool,
    /// 行き先（`wss://<名前>[:<番号>]/pc`）
    pub relay: Option<&'a str>,
    /// PC の札を受け取った（署名・PC の番号・行き先を確かめるのは、線の側）
    pub has_ticket: bool,
}

/// 閉じている理由（値は含めない）。並びは、確かめる順。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// この版には、行き先の範囲が入っていない
    NotInThisBuild,
    /// 設定で「使わない」になっている（既定）
    UserOff,
    /// UNIHUB にサインインしていない
    SignedOut,
    /// 管理に聞けていない（まだ聞いていない・通信が切れた・返事の形が違う）
    NoAnswer,
    /// 運営が受付を閉じている
    ServiceClosed,
    /// 行き先が無い・形が違う・版の範囲の外
    Destination,
    /// PC の札が無い
    NoTicket,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Switch {
    /// 閉じる（線を始めない・開いていれば終える）
    Off(Why),
    /// いまの線をそのままにする（開いている間に、管理へ聞けなかったとき）
    Keep,
    /// 開ける（この行き先へつなぐ）
    On(SecureDest),
}

/// 管理へ聞きに行ってよいか。手元の 3 つ（版・設定・サインイン）がそろうまでは聞かない。
pub fn may_ask(l: &Local) -> Result<(), Why> {
    if l.hosts.is_empty() {
        return Err(Why::NotInThisBuild);
    }
    if !l.user_on {
        return Err(Why::UserOff);
    }
    if !l.signed_in {
        return Err(Why::SignedOut);
    }
    Ok(())
}

/// 門を開けるか。`answer` は管理のいちばん新しい返事（聞けていなければ None）、`open_now` はいま線が開いているか。
pub fn decide(l: &Local, answer: Option<&Answer>, open_now: bool) -> Switch {
    if let Err(why) = may_ask(l) {
        return Switch::Off(why);
    }
    let Some(a) = answer else {
        return if open_now { Switch::Keep } else { Switch::Off(Why::NoAnswer) };
    };
    if !a.open {
        return Switch::Off(Why::ServiceClosed);
    }
    let Some(to) = a.relay.and_then(|url| dest::parse_wss(url, l.hosts)) else {
        return Switch::Off(Why::Destination);
    };
    if !a.has_ticket {
        return Switch::Off(Why::NoTicket);
    }
    Switch::On(to)
}

/// 配布版の決まり（この版に入っている範囲で決める）。
pub fn shipped(user_on: bool, signed_in: bool, answer: Option<&Answer>, open_now: bool) -> Switch {
    decide(&Local { hosts: dest::RELAY_HOSTS, user_on, signed_in }, answer, open_now)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALLOW: &[&str] = &["relay.example.jp"];
    const GOOD: &str = "wss://relay.example.jp/pc";

    fn local(hosts: &'static [&'static str], user_on: bool, signed_in: bool) -> Local<'static> {
        Local { hosts, user_on, signed_in }
    }

    fn full() -> Answer<'static> {
        Answer { open: true, relay: Some(GOOD), has_ticket: true }
    }

    /// 管理の返事の、ありうる形を全部（聞けていない・開閉・行き先 5 通り・札の有無）
    fn answers() -> Vec<Option<Answer<'static>>> {
        let relays = [None, Some(GOOD), Some("wss://tokyo-1.relay.example.jp:8443/pc"), Some("ws://127.0.0.1:4000/pc"), Some("wss://evil.test/pc")];
        let mut out = vec![None];
        for open in [false, true] {
            for relay in relays {
                for has_ticket in [false, true] {
                    out.push(Some(Answer { open, relay, has_ticket }));
                }
            }
        }
        out
    }

    /// 手元の条件と返事の、全部の組み合わせで `f` を呼ぶ。開いた数を返す
    fn opened(hosts: &'static [&'static str], mut f: impl FnMut(&Local, Option<&Answer>, bool, &Switch)) -> usize {
        let mut n = 0;
        for user_on in [false, true] {
            for signed_in in [false, true] {
                for a in answers() {
                    for open_now in [false, true] {
                        let l = local(hosts, user_on, signed_in);
                        let s = decide(&l, a.as_ref(), open_now);
                        if matches!(s, Switch::On(_)) {
                            n += 1;
                        }
                        f(&l, a.as_ref(), open_now, &s);
                    }
                }
            }
        }
        n
    }

    #[test]
    fn 配布版の値では_どの組み合わせでも開かず_管理へも聞かない() {
        // いまの配布版には、行き先の範囲を入れていない。門を開けると決めたら、ここと docs を一緒に変える
        assert!(dest::RELAY_HOSTS.is_empty());
        let mut seen = 0;
        let n = opened(dest::RELAY_HOSTS, |l, a, open_now, s| {
            seen += 1;
            assert_eq!(*s, Switch::Off(Why::NotInThisBuild), "{l:?} {a:?} {open_now}");
            assert_eq!(may_ask(l), Err(Why::NotInThisBuild));
            assert_eq!(shipped(l.user_on, l.signed_in, a, open_now), Switch::Off(Why::NotInThisBuild));
        });
        assert_eq!(n, 0);
        // 手元の条件 4 通り × 管理の返事 21 通り × いま開いているか 2 通り
        assert_eq!(seen, 168);
        // 毒味：同じ組み合わせを、範囲の入った版で回すと、開く組み合わせがある（上の確かめが空回りでない）
        assert!(opened(ALLOW, |_, _, _, _| {}) > 0);
    }

    #[test]
    fn 六つがそろったときだけ開く() {
        let all = local(ALLOW, true, true);
        let Switch::On(to) = decide(&all, Some(&full()), false) else { panic!("開く") };
        assert_eq!((to.host(), to.port()), ("relay.example.jp", 443));
        // 開く組み合わせは、手元の 3 つがそろい、返事が「開いている・範囲の中の行き先・札あり」のときだけ
        let n = opened(ALLOW, |l, a, _, s| {
            let ready = l.user_on && l.signed_in && a.is_some_and(|a| a.open && a.has_ticket && a.relay.is_some_and(|u| dest::parse_wss(u, ALLOW).is_some()));
            assert_eq!(matches!(s, Switch::On(_)), ready, "{l:?} {a:?}");
        });
        // 行き先 2 通り（範囲そのもの・その下の名前）× いま開いているか 2 通り
        assert_eq!(n, 4);
    }

    #[test]
    fn 一つ欠けると_その理由で閉じる() {
        let all = local(ALLOW, true, true);
        assert_eq!(decide(&local(&[], true, true), Some(&full()), false), Switch::Off(Why::NotInThisBuild));
        assert_eq!(decide(&local(ALLOW, false, true), Some(&full()), false), Switch::Off(Why::UserOff));
        assert_eq!(decide(&local(ALLOW, true, false), Some(&full()), false), Switch::Off(Why::SignedOut));
        assert_eq!(decide(&all, None, false), Switch::Off(Why::NoAnswer));
        assert_eq!(decide(&all, Some(&Answer { open: false, ..full() }), false), Switch::Off(Why::ServiceClosed));
        assert_eq!(decide(&all, Some(&Answer { relay: None, ..full() }), false), Switch::Off(Why::Destination));
        assert_eq!(decide(&all, Some(&Answer { has_ticket: false, ..full() }), false), Switch::Off(Why::NoTicket));
    }

    #[test]
    fn 理由は_決めた順で最初に欠けたもの() {
        let nothing = Answer { open: false, relay: None, has_ticket: false };
        assert_eq!(decide(&local(&[], false, false), Some(&nothing), false), Switch::Off(Why::NotInThisBuild));
        assert_eq!(decide(&local(ALLOW, false, false), Some(&nothing), false), Switch::Off(Why::UserOff));
        assert_eq!(decide(&local(ALLOW, true, false), Some(&nothing), false), Switch::Off(Why::SignedOut));
        assert_eq!(decide(&local(ALLOW, true, true), Some(&nothing), false), Switch::Off(Why::ServiceClosed));
        assert_eq!(decide(&local(ALLOW, true, true), Some(&Answer { open: true, ..nothing }), false), Switch::Off(Why::Destination));
    }

    #[test]
    fn 手元の三つがそろうまで_管理へ聞かない() {
        assert_eq!(may_ask(&local(&[], true, true)), Err(Why::NotInThisBuild));
        assert_eq!(may_ask(&local(ALLOW, false, true)), Err(Why::UserOff));
        assert_eq!(may_ask(&local(ALLOW, true, false)), Err(Why::SignedOut));
        assert_eq!(may_ask(&local(ALLOW, true, true)), Ok(()));
    }

    #[test]
    fn 行き先は_版の範囲の_wss_だけ() {
        let all = local(ALLOW, true, true);
        for bad in [
            "ws://127.0.0.1:4000/pc",
            "ws://relay.example.jp/pc",
            "https://relay.example.jp/pc",
            "wss://evil.test/pc",
            "wss://relay.example.jp.evil.test/pc",
            "wss://evilrelay.example.jp/pc",
            "wss://203.0.113.7/pc",
            "wss://relay.example.jp/pc/pc-1",
            "wss://user@relay.example.jp/pc",
            "",
        ] {
            assert_eq!(decide(&all, Some(&Answer { relay: Some(bad), ..full() }), false), Switch::Off(Why::Destination), "{bad}");
        }
        let Switch::On(to) = decide(&all, Some(&Answer { relay: Some("wss://tokyo-1.relay.example.jp:8443/pc"), ..full() }), false) else { panic!("開く") };
        assert_eq!((to.host(), to.port()), ("tokyo-1.relay.example.jp", 8443));
    }

    #[test]
    fn 開いている間に聞けなかったら_いまの線のまま_閉じる合図や設定は_すぐ効く() {
        let all = local(ALLOW, true, true);
        assert_eq!(decide(&all, None, true), Switch::Keep);
        assert_eq!(decide(&all, None, false), Switch::Off(Why::NoAnswer));
        // 開いていても、運営の合図・利用者の設定・サインアウトでは閉じる
        assert_eq!(decide(&all, Some(&Answer { open: false, ..full() }), true), Switch::Off(Why::ServiceClosed));
        assert_eq!(decide(&local(ALLOW, false, true), None, true), Switch::Off(Why::UserOff));
        assert_eq!(decide(&local(ALLOW, true, false), Some(&full()), true), Switch::Off(Why::SignedOut));
        // 行き先が変わったら、新しい行き先を返す（呼ぶ側が、いまの線と比べてつなぎ直す）
        let Switch::On(to) = decide(&all, Some(&Answer { relay: Some("wss://b.relay.example.jp/pc"), ..full() }), true) else { panic!("開く") };
        assert_eq!(to.host(), "b.relay.example.jp");
    }

    #[test]
    fn 版に入れる名前は_そのまま行き先として通る形だけ() {
        // いまは空なので何も確かめない。名前を入れたときに、形の違う名前（大文字・空・番地）が混ざっていれば、ここで落ちる
        for h in dest::RELAY_HOSTS {
            assert!(dest::parse_wss(&format!("wss://{h}/pc"), dest::RELAY_HOSTS).is_some(), "{h}");
        }
    }
}
