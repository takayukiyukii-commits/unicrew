// @vitest-environment node
import { afterEach,describe,expect,it,vi } from "vitest";
import { Uint8ArrayReader,Uint8ArrayWriter,ZipWriter } from "@zip.js/zip.js/index-native.js";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { extensionInfo,readTheme,searchThemes,searchWord } from "./open-vsx";
import { blend,extractThemes,themeJson } from "./open-vsx-theme";

const root="https://open-vsx.org/api/Colors/Sea/1.2.3/file/";
const files={manifest:root+"package.json",download:root+"Colors.Sea-1.2.3.vsix",sha256:root+"Colors.Sea-1.2.3.sha256"};
const source={namespace:"Colors",name:"Sea",version:"1.2.3",files,license:"MIT",verified:true};
const ext=extensionInfo(source,"Colors","Sea");
const declaration={label:"海",uiTheme:"vs",path:"./themes/one.json"};
const manifest={name:"Sea",version:"1.2.3",publisher:"Colors",license:"MIT",contributes:{themes:[declaration]}};
const txt=(s:string)=>new TextEncoder().encode(s);
const json=(a:unknown)=>txt(JSON.stringify(a));
const data=JSON.stringify(manifest);
const hue='{"include":"../base.jsonc","colors":{"focusBorder":"#123",},}';
async function vsix(extra:Record<string,string>={}){
  const stream=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false,level:0});
  const files={"package.json":data,"themes/one.json":hue,
    "base.jsonc":'/* 青 */ {"colors":{"editor.background":"#ABCDEF"}}',
    "ignored.js":"throw new Error('ignored')",...extra};
  for(const [file,raw] of Object.entries(files))await stream.add("extension/"+file,new Uint8ArrayReader(txt(raw)));
  return new Uint8Array(await stream.close());
}
afterEach(()=>vi.unstubAllGlobals());
describe("Open VSX の配色",()=>{
  it("検索は配色名だけ。配布元・版・3つのファイルの場所・利用条件を検査",()=>{
    expect(searchWord("  海の色  ")).toBe("海の色");
    for(const word of ["a".repeat(65),"a\nb","github_pat_"+"x".repeat(11),"https://example.invalid/","a\u2066b","a\t"])expect(searchWord(word)).toBe("");
    for(const patch of [{name:"extra"},{namespace:"other"},{license:"unknown"},{version:"1.2.2"},{version:"../"},
      {files:{...files,download:root+"../code.vsix"}},{files:{...files,manifest:root+"other-package.json"}},
      {files:{...files,sha256:"https://open-vsx.org.example.invalid/api/Sea/1.sha256"}}]){
      expect(()=>extensionInfo({...source,...patch},"Colors","Sea")).toThrow();
    }
  });
  it("書式の違いを確かめて色だけを読む",async()=>{
    expect(themeJson('{"//a\\"":"//","b":"/* */",/* 余分 */}')).toEqual({'//a"':'//',b:"/* */"});
    for(const bad of ['{"c":/*1*/}',"{}/*","[]","{} function(){}","{a:1}"])expect(()=>themeJson(bad)).toThrow();
    expect(blend("#fff8","#000000")).toBe("#888888");
    expect(blend("#00ffff00","#123456")).toBe("#123456");
    expect(blend("url(file)","#ffffff")).toBeNull();
    const original=await vsix();
    expect(await extractThemes(original.buffer,json(manifest),ext)).toEqual([{name:"海",side:"light",colors:{canvas:"#abcdef",accent:"#112233"}}]);
  });
  it("版の食い違い、過剰な参照、重複、外部参照、容量超過を断る",async()=>{
    const many=Object.fromEntries(Array.from({length:9},(_,i)=>[i===0?"themes/one.json":"themes/"+i+".json",i<8?
      JSON.stringify({include:"./"+(i+1)+".json"}):hue]));
    for(const extra of [{"package.json":JSON.stringify({...manifest,version:"1.2.4"})},
      {"base.jsonc":'{"include":"themes/one.json"}'},{"BASE.jsonc":"{}"},{"themes/one.json":" ".repeat(262145)},
      {"themes/one.json":'{"include":"../../base.jsonc"}'},{"themes/one.json":'{"include":"https://test.invalid/a.json"}'},
      {"themes/one.json":'{"include":"../ignored.js"}'},many]){
      await expect(extractThemes((await vsix(extra)).buffer,json(manifest),ext)).rejects.toThrow();
    }
  });
  it("候補を絞り、確認した版の検査値が合うまで読まない",async()=>{
    const bytes=await vsix();
    let checksum="0".repeat(64);
    let changed=false;
    const get=vi.fn(async(url:string,init:RequestInit)=>{
      expect(init).toMatchObject({redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store"});
      if(url.startsWith("https://open-vsx.org/api/-/search?")){
        expect(new URL(url).searchParams.get("query")).toBe("海");
        return Response.json({extensions:[source,{namespace:"../",name:"other"}]});
      }
      if(url==="https://open-vsx.org/api/Colors/Sea")return Response.json({...source,verified:!changed});
      if(url===ext.manifest)return new Response(data);
      if(url===ext.archive)return new Response(bytes);
      if(url===ext.digest)return new Response(checksum);
      throw Error("unknown");
    });
    vi.stubGlobal("fetch",get);
    const controller=new AbortController();
    const {signal}=controller;
    expect(await searchThemes("海","downloadCount",signal)).toEqual({list:[ext],skipped:1});
    expect(get).toHaveBeenCalledTimes(2);
    changed=true;
    await expect(readTheme(ext,signal)).rejects.toThrow("changed");
    expect(get).toHaveBeenCalledTimes(3);
    changed=false;
    await expect(readTheme(ext,signal)).rejects.toThrow("checksum");
    checksum=bytesToHex(sha256(bytes));
    expect(await readTheme(ext,signal)).toHaveLength(1);
    controller.abort();
    const count=get.mock.calls.length;
    await expect(readTheme(ext,signal)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(count);
  });
  it("応答の大きさはヘッダーと実際の受け取り量で確かめる",async()=>{
    const signal=new AbortController().signal;
    vi.stubGlobal("fetch",async()=>new Response("",{headers:{"content-length":String(1024*1024)}}));
    await expect(searchThemes("海","relevance",signal)).rejects.toThrow("download");
    vi.stubGlobal("fetch",async()=>new Response(" ".repeat(512*1024+1)));
    await expect(searchThemes("海","rating",signal)).rejects.toThrow("size");
  });
});
