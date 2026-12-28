//! 配布先の接続条件。接続の選択は会話ごとで、以前の入り切りの設定は使わない。
//! 共有中の本人に対し、受付が開き、許可した行き先と札が返った場合に限る。
//! 署名・時刻・本人の範囲は app/managed.rs で、組織の制限は PC と共有の両方で確かめる。
use super::dest::{self, SecureDest};

/// 手元だけで分かること。
#[derive(Clone, Copy, Debug)]
pub struct Local<'a> {
    /// この版に入っている行き先の範囲（配布版では `dest::RELAY_HOSTS`）
    pub hosts: &'a [&'a str],
    /// 利用者がこの会話の共有を開始した
    pub sharing: bool,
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
    /// いま共有している会話がない
    NotSharing,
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
    if !l.sharing {
        return Err(Why::NotSharing);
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
pub fn shipped(sharing: bool, signed_in: bool, answer: Option<&Answer>, open_now: bool) -> Switch {
    decide(&Local { hosts: dest::RELAY_HOSTS, sharing, signed_in }, answer, open_now)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALLOW: &[&str] = &["relay.example.jp"];
    const GOOD: &str = "wss://relay.example.jp/pc";

    fn local(hosts: &'static [&'static str], sharing: bool, signed_in: bool) -> Local<'static> {
        Local { hosts, sharing, signed_in }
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
        for sharing in [false, true] {
            for signed_in in [false, true] {
                for a in answers() {
                    for open_now in [false, true] {
                        let l = local(hosts, sharing, signed_in);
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
    fn production_needs_an_active_share_and_the_exact_destination() {
        let a=Answer{relay:Some("wss://relay.zuboland.jp/pc"),..full()};
        assert!(matches!(shipped(true,true,Some(&a),false),Switch::On(_)));
        for (sharing,signed) in [(false,false),(false,true),(true,false)] {
            assert!(matches!(shipped(sharing,signed,Some(&a),false),Switch::Off(_)));
        }
        assert!(matches!(shipped(true,true,Some(&full()),false),Switch::Off(_)));
    }

    #[test]
    fn 六つがそろったときだけ開く() {
        let all = local(ALLOW, true, true);
        let Switch::On(to) = decide(&all, Some(&full()), false) else { panic!("開く") };
        assert_eq!((to.host(), to.port()), ("relay.example.jp", 443));
        // 開く組み合わせは、手元の 3 つがそろい、返事が「開いている・範囲の中の行き先・札あり」のときだけ
        let n = opened(ALLOW, |l, a, _, s| {
            let ready = l.sharing && l.signed_in && a.is_some_and(|a| a.open && a.has_ticket && a.relay.is_some_and(|u| dest::parse_wss(u, ALLOW).is_some()));
            assert_eq!(matches!(s, Switch::On(_)), ready, "{l:?} {a:?}");
        });
        // 行き先 2 通り（範囲そのもの・その下の名前）× いま開いているか 2 通り
        assert_eq!(n, 4);
    }

    #[test]
    fn 一つ欠けると_その理由で閉じる() {
        let all = local(ALLOW, true, true);
        assert_eq!(decide(&local(&[], true, true), Some(&full()), false), Switch::Off(Why::NotInThisBuild));
        assert_eq!(decide(&local(ALLOW, false, true), Some(&full()), false), Switch::Off(Why::NotSharing));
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
        assert_eq!(decide(&local(ALLOW, false, false), Some(&nothing), false), Switch::Off(Why::NotSharing));
        assert_eq!(decide(&local(ALLOW, true, false), Some(&nothing), false), Switch::Off(Why::SignedOut));
        assert_eq!(decide(&local(ALLOW, true, true), Some(&nothing), false), Switch::Off(Why::ServiceClosed));
        assert_eq!(decide(&local(ALLOW, true, true), Some(&Answer { open: true, ..nothing }), false), Switch::Off(Why::Destination));
    }

    #[test]
    fn 手元の三つがそろうまで_管理へ聞かない() {
        assert_eq!(may_ask(&local(&[], true, true)), Err(Why::NotInThisBuild));
        assert_eq!(may_ask(&local(ALLOW, false, true)), Err(Why::NotSharing));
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
        assert_eq!(decide(&local(ALLOW, false, true), None, true), Switch::Off(Why::NotSharing));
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
