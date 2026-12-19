import { shareable } from "./shareable";

export type DeviceMove={receipt:string;peer:string;at:number;state:"pending"|"received"};
export const isTicket=(raw:unknown):raw is string=>typeof raw==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw);

export function restoreDeviceMove(value:unknown):DeviceMove|undefined{
  if(!value||typeof value!=="object")return;
  const v=value as DeviceMove;
  if(isTicket(v.receipt)&&shareable(v.peer,40)&&v.peer===v.peer.trim()&&Number.isSafeInteger(v.at)&&v.at>0&&(v.state==="pending"||v.state==="received"))
    return {receipt:v.receipt,peer:v.peer,at:v.at,state:v.state};
}
