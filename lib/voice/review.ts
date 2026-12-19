/** 送り先へ渡すものと聞き直すものを同じ WAV にする。ファイルの名前や録音機器の情報は含めない。 */
export function voiceWave(mono: Float32Array) {
  const n=mono.length;
  if (!n || n>300*16000) throw Error("API_INVALID");
  const bytes=new Uint8Array(44+n*2);
  const view=new DataView(bytes.buffer);
  const word=(offset:number,value:string)=>bytes.set(new TextEncoder().encode(value),offset);
  word(0,"RIFF");
  view.setUint32(4,bytes.length-8,true);
  word(8,"WAVEfmt ");
  view.setUint32(16,16,true);
  view.setUint16(20,1,true);
  view.setUint16(22,1,true);
  view.setUint32(24,16000,true);
  view.setUint32(28,32000,true);
  view.setUint16(32,2,true);
  view.setUint16(34,16,true);
  word(36,"data");
  view.setUint32(40,n*2,true);
  for(let i=0;i<n;i++){
    const v=Math.min(1,Math.max(-1,mono[i]));
    view.setInt16(44+i*2,Math.round(v*(v<0?32768:32767)),true);
  }
  return new Blob([bytes],{type:"audio/wav"});
}
