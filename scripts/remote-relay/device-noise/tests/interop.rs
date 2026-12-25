//! PC 役（Rust の snow）と、端末役（同じ snow を WebAssembly にしたものを node で動かす）が、互いに読めるか。
//! 設計 9-1 の「暗号化の握手と流れ：双方向で 1 万通、取りこぼし 0・改ざんを入れたら必ず失敗」を手元で確かめる。
//!
//! 要るもの：node と、wasm-bindgen の出力（`UC_NOISE_PKG` にフォルダ）。無ければ何もしない。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use uc_device_noise::{MAX_PLAIN, NOISE_PARAMS, TAG_LEN};

const PRO: &[u8] = b"uc-remote-noise-v1\0conn-1\0device-1\0pc-1";

fn hex(b: &[u8]) -> String {
    if b.is_empty() {
        return "-".to_string();
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    if s == "-" {
        return Vec::new();
    }
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).expect("16 進")).collect()
}

struct Node {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl Node {
    fn start(pkg: &str) -> Node {
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/interop.mjs");
        let mut child = Command::new("node").arg(script).arg(pkg).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().expect("node を起動できない");
        let stdin = child.stdin.take();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Node { child, stdin, stdout }
    }

    /// 1 行送って 1 行受ける。`Ok(バイト列)` か `Err(理由)`
    fn ask(&mut self, line: &str) -> Result<Vec<u8>, String> {
        let stdin = self.stdin.as_mut().expect("端末役の入力の口");
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut reply = String::new();
        self.stdout.read_line(&mut reply).unwrap();
        let reply = reply.trim();
        match reply.split_once(' ') {
            Some(("ok", h)) => Ok(unhex(h)),
            Some(("err", why)) => Err(why.to_string()),
            _ => panic!("端末役の返事が読めない：{reply:?}"),
        }
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        // 入力の口を閉じてから待つ（開いたままだと、端末役が終わらずに待ち続ける）
        if let Some(mut stdin) = self.stdin.take() {
            let _ = writeln!(stdin, "quit");
        }
        let _ = self.child.wait();
    }
}

fn pc_keys() -> snow::Keypair {
    snow::Builder::new(NOISE_PARAMS.parse().unwrap()).generate_keypair().unwrap()
}

/// 握手を通して、PC 役の側の暗号化の状態を返す
fn handshake(node: &mut Node, pc: &snow::Keypair, device_public: &[u8]) -> snow::TransportState {
    let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).local_private_key(&pc.private).unwrap().prologue(PRO).unwrap().build_responder().unwrap();
    let first = node.ask(&format!("start {} {}", hex(&pc.public), hex(PRO))).expect("端末役が握手を始められない");
    let mut buf = vec![0u8; 65535];
    hs.read_message(&first, &mut buf).expect("PC 役が握手の 1 通目を読めない");
    assert_eq!(hs.get_remote_static().unwrap(), device_public, "握手で受けた端末の鍵が、端末役の公開鍵と同じ");
    let n = hs.write_message(&[], &mut buf).unwrap();
    node.ask(&format!("finish {}", hex(&buf[..n]))).expect("端末役が握手の返事を読めない");
    hs.into_transport_mode().unwrap()
}

/// 試験のデータ用の、決まった並びの数（暗号には使わない）
struct Xs(u64);
impl Xs {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

#[test]
#[ignore = "node と、wasm-bindgen の出力（UC_NOISE_PKG）が要る"]
fn pc_役と端末役が_両向きに_1_万通ずつ_取りこぼしなく読める() {
    let Ok(pkg) = std::env::var("UC_NOISE_PKG") else { return };
    let mut node = Node::start(&pkg);
    let device_public = node.ask("keys").unwrap();
    assert_eq!(device_public.len(), 32);
    let pc = pc_keys();
    let mut t = handshake(&mut node, &pc, &device_public);
    let mut xs = Xs(0x9e37_79b9_7f4a_7c15);
    let rounds: usize = std::env::var("UC_NOISE_ROUNDS").ok().and_then(|s| s.parse().ok()).unwrap_or(10_000);
    let mut bytes = 0usize;
    for i in 0..rounds {
        // 大きさ：ふだんは小さく、ときどき上限ちょうど・空
        let len = match i % 211 {
            0 => MAX_PLAIN,
            1 => 0,
            _ => (xs.next() % 700) as usize,
        };
        let plain: Vec<u8> = (0..len).map(|_| xs.next() as u8).collect();
        let mut sealed = vec![0u8; len + TAG_LEN];
        let n = t.write_message(&plain, &mut sealed).unwrap();
        let back = node.ask(&format!("echo {}", hex(&sealed[..n]))).unwrap_or_else(|e| panic!("{i} 通目を端末役が開けない：{e}"));
        let mut opened = vec![0u8; back.len()];
        let n = t.read_message(&back, &mut opened).unwrap_or_else(|_| panic!("{i} 通目の返事を PC 役が開けない"));
        let want: Vec<u8> = plain.iter().map(|x| x ^ 0x5a).collect();
        assert_eq!(&opened[..n], &want[..], "{i} 通目の中身");
        bytes += len;
    }
    println!("{{\"rounds\":{rounds},\"bytes_each_way\":{bytes}}}");
}

#[test]
#[ignore = "node と、wasm-bindgen の出力（UC_NOISE_PKG）が要る"]
fn 改ざん_順番違い_別の鍵は_どちらの側でも必ず失敗する() {
    let Ok(pkg) = std::env::var("UC_NOISE_PKG") else { return };
    let mut node = Node::start(&pkg);
    let device_public = node.ask("keys").unwrap();
    let pc = pc_keys();

    // 1) PC→端末の暗号文を 1 ビット変える：端末は開けず、そのあとは正しい暗号文も開けない（閉じる）
    for at in [0, 4, 5, 5 + TAG_LEN - 1] {
        let mut t = handshake(&mut node, &pc, &device_public);
        let mut c = vec![0u8; 5 + TAG_LEN];
        t.write_message(b"hello", &mut c).unwrap();
        let mut bad = c.clone();
        bad[at] ^= 1;
        assert_eq!(node.ask(&format!("open {}", hex(&bad))), Err("open".to_string()), "{at} バイト目を変えた");
        assert_eq!(node.ask(&format!("open {}", hex(&c))), Err("state".to_string()), "開けなかったあとは閉じている");
        assert_eq!(node.ask("seal 00"), Err("state".to_string()));
    }

    // 2) 端末→PC の暗号文を 1 ビット変える：PC は開けない
    let mut t = handshake(&mut node, &pc, &device_public);
    let mut sealed = node.ask("seal 68656c6c6f").unwrap();
    sealed[2] ^= 1;
    let mut buf = vec![0u8; sealed.len()];
    assert!(t.read_message(&sealed, &mut buf).is_err());

    // 3) 順番を入れ替える・同じ暗号文をもう一度渡す：開けない
    let mut t = handshake(&mut node, &pc, &device_public);
    let mut a = vec![0u8; 1 + TAG_LEN];
    let mut b = vec![0u8; 1 + TAG_LEN];
    t.write_message(b"a", &mut a).unwrap();
    t.write_message(b"b", &mut b).unwrap();
    assert_eq!(node.ask(&format!("open {}", hex(&b))), Err("open".to_string()));
    let mut t = handshake(&mut node, &pc, &device_public);
    let mut a = vec![0u8; 1 + TAG_LEN];
    t.write_message(b"a", &mut a).unwrap();
    assert_eq!(node.ask(&format!("open {}", hex(&a))), Ok(b"a".to_vec()));
    assert_eq!(node.ask(&format!("open {}", hex(&a))), Err("open".to_string()), "同じ暗号文の使い回しは開けない");

    // 4) 端末が思っている PC の鍵が違う：PC は握手の 1 通目を読めない
    let other = pc_keys();
    let first = node.ask(&format!("start {} {}", hex(&other.public), hex(PRO))).unwrap();
    let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).local_private_key(&pc.private).unwrap().prologue(PRO).unwrap().build_responder().unwrap();
    let mut buf = vec![0u8; 65535];
    assert!(hs.read_message(&first, &mut buf).is_err());

    // 5) 前置き（接続・端末・PC の番号）が違う：PC は握手の 1 通目を読めない
    let first = node.ask(&format!("start {} {}", hex(&pc.public), hex(b"uc-remote-noise-v1\0conn-2\0device-1\0pc-1"))).unwrap();
    let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).local_private_key(&pc.private).unwrap().prologue(PRO).unwrap().build_responder().unwrap();
    assert!(hs.read_message(&first, &mut buf).is_err());

    // 6) 握手の返事を変える：端末は読めず、やり直せない
    let first = node.ask(&format!("start {} {}", hex(&pc.public), hex(PRO))).unwrap();
    let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).local_private_key(&pc.private).unwrap().prologue(PRO).unwrap().build_responder().unwrap();
    hs.read_message(&first, &mut buf).unwrap();
    let n = hs.write_message(&[], &mut buf).unwrap();
    let mut bad = buf[..n].to_vec();
    bad[n - 1] ^= 1;
    assert_eq!(node.ask(&format!("finish {}", hex(&bad))), Err("handshake".to_string()));
    assert_eq!(node.ask(&format!("finish {}", hex(&buf[..n]))), Err("state".to_string()));

    // 7) 大きすぎる：端末は 16KB を超える平文を暗号化しない。鍵の長さが違えば始めない
    let _ = handshake(&mut node, &pc, &device_public);
    assert_eq!(node.ask(&format!("seal {}", "00".repeat(MAX_PLAIN + 1))), Err("too_big".to_string()));
    assert_eq!(node.ask(&format!("start {} {}", hex(&pc.public[..31]), hex(PRO))), Err("key".to_string()));

    // 8) 握手のたびに、1 通目（使い捨ての鍵）が違う
    let f1 = node.ask(&format!("start {} {}", hex(&pc.public), hex(PRO))).unwrap();
    let f2 = node.ask(&format!("start {} {}", hex(&pc.public), hex(PRO))).unwrap();
    assert_ne!(f1, f2);
}
