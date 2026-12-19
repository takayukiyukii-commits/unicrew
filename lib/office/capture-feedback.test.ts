import {afterEach,expect,it,vi} from "vitest";
import {captureFeedback,playCaptureCue} from "./capture-feedback";
import {loadSettings} from "../storage";

afterEach(()=>vi.unstubAllGlobals());

it("撮影・撮影音・動きは個別に指定し、撮影を停止中はすべて使わない",()=>{
  const defaults=loadSettings();
  expect(captureFeedback(defaults)).toEqual({});
  expect(captureFeedback({...defaults,windowCapture:true})).toEqual({});
  expect(captureFeedback({...defaults,windowCaptureSound:true,windowCaptureMotion:true})).toEqual({});
  const settings={...defaults,windowCapture:true,windowCaptureSound:true};
  expect(captureFeedback(settings)).toEqual({sound:"tone"});
  expect(captureFeedback({...settings,windowCaptureTone:"pop",windowCaptureFlash:true})).toEqual({sound:"pop",flash:true});
  expect(captureFeedback({...settings,windowCaptureTone:"shutter",windowCaptureMotion:true})).toEqual({sound:"shutter",animate:true});
});

it("3種の音を区別し、最後の音を出したら終了。再生できない音も残さない",()=>{
  const cues:number[]=[];
  const close=vi.fn(async()=>{});
  const gain={setValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()};
  let suspended=false;
  vi.stubGlobal("AudioContext",class {
    state=suspended?"suspended":"running";
    currentTime=0;
    close=close;
    createOscillator(){return {
      frequency:{setValueAtTime:(n:number)=>cues.push(n),exponentialRampToValueAtTime:vi.fn()},
      connect:()=>({connect:vi.fn()}),start:vi.fn(),onended:undefined as (()=>void)|undefined,
      stop(){if(!suspended)this.onended?.()},
    }}
    createGain(){return {gain}}
  });
  for(const choice of ["tone","pop","shutter"] as const)playCaptureCue(choice);
  expect(cues).toEqual([880,390,1400,1100]);
  expect(close).toHaveBeenCalledTimes(3);
  suspended=true;
  playCaptureCue();
  expect(close).toHaveBeenCalledTimes(4);
});
