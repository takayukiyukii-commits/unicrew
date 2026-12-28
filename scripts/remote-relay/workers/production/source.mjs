// 上限の照合にだけ渡し、接続元は部屋やログへ渡さない。不明な接続元は全て同じ枠。
export function sourceKey(ip) {
  if (!ip || ip.length > 45 || !/^[0-9a-fA-F:.]+$/.test(ip)) return "unknown";
  if (!ip.includes(":")) {
    const octets = ip.split(".");
    return octets.length === 4 && octets.every((v) => /^(0|[1-9][0-9]{0,2})$/.test(v) && Number(v) < 256)
      ? ip : "unknown";
  }
  try {
    // URL の IPv6 構文検査・正規化後に、省略された 0 を補って上位64ビットを取る。
    const address = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
    const [head, tail] = address.split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    return [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].slice(0, 4).join(":");
  } catch {
    return "unknown";
  }
}
