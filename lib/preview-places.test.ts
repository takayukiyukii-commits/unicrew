import { describe, expect, it } from "vitest";
import { clearPlaces, places, recentPage, rememberPage, serviceLine, serviceOrigin, watchServices } from "./preview-places";

describe("作業フォルダの開発ページ", () => {
  it("端末の出力断片と色を扱い、引数や画面を保持しない", () => {
    const seen=watchServices();
    seen("D:/a","\x1b[1;32m➜ Local:\x1b[0m http://local");
    seen("D:/a","host:3000");
    expect(places("D:/a","default").origins).toEqual([]);
    seen("D:/a","1/secret?test=unused\n  Listening at https://[::1]:9020/\n");
    seen("D:/a","server is running on http://0.0.0.0:3000/\r\n");
    expect(places("d:\\a","default").origins).toEqual(["http://127.0.0.1:3000","https://[::1]:9020","http://localhost:30001"]);
    expect(places("D:/a","private").origins).toEqual([]);
    seen("D:/a","Local: http://local");
    seen("D:/b","host:5000/\n");
    expect(places("D:/b","work").origins).toEqual([]);
    clearPlaces("D:/a","default");
    expect(places("D:/a","default").origins).toEqual([]);
  });
  it("起動案内と別のリンクや宛先、古い情報を含めない",()=>{
    for(const v of ["http://192.168.0.1:8080/","http://localhost.local:8020/","https://127.0.0.1:22","http://localhost:12345.example.org","http://localhost:65536/","file:///tmp"]){
      expect(serviceOrigin(v)).toBeUndefined();
      serviceLine("D:/b","Local: "+v,0);
    }
    serviceLine("D:/b","Local: https://example.test/ see http://localhost:8022/",0);
    serviceLine("D:/b","visit http://localhost:3002/",0);
    expect(places("D:/b","work",1).origins).toEqual([]);
    serviceLine("D:/b","- Local: http://localhost:8080",0);
    expect(places("D:/b","work",1).origins).toEqual(["http://localhost:8080"]);
    expect(places("D:/b","work",2*60*60*1000).origins).toEqual([]);
  });
  it("履歴は画面の種類ごとに分離し、認証・招待を除外する",()=>{
    for(const v of ["login","auth/return","connect/yes","%69nvite/k","invite%2Ft","reset","sso","abc/123456789","abc/%","abc/%252Flogin","t/abcd"+"a".repeat(48)])
      expect(recentPage("https://example.test/"+v)).toBeUndefined();
    const folder="D:/c";
    rememberPage(folder,"private","https://example.test/tmp");
    for(let i=0;i<9;i++)rememberPage(folder,"default","http://localhost:4040/"+i+"?color=red#demo");
    rememberPage(folder,"default","http://localhost:4040/6#x");
    const current=places(folder,"default");
    expect(current.recent).toHaveLength(8);
    expect(current.recent[0]).toBe("http://localhost:4040/6");
    expect(current.origins).toEqual(["http://localhost:4040"]);
    expect(places(folder,"private").recent).toEqual([]);
    expect(places(folder,"work").recent).toEqual([]);
    clearPlaces(folder,"default");
    expect(places(folder,"default").origins).toEqual([]);
  });
});
