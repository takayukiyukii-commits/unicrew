export const draftPrefix = "unicrew.chatDraft.v1.";
export const officeDraftPrefix = (id: string) => draftPrefix + "[" + JSON.stringify(id) + ",";

export function clearDeviceDrafts(id?:string,storage?:Storage) {
  try {
    const store=storage??window.localStorage;
    for(let i=store.length-1;i>=0;i--){
      const key=store.key(i);
      if(!key?.startsWith(draftPrefix))continue;
      if(id!==undefined && !key.startsWith(officeDraftPrefix(id)))continue;
      store.removeItem(key);
    }
    return true;
  }catch(error){
    console.warn("このPCの下書きを消せませんでした",error instanceof Error?error.name:"storage");
    return false;
  }
}
