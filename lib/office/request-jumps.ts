/** 末尾近くでは複数の依頼の移動先が同じになるので、押した行を優先して覚える。 */
export function requestNeighbors(tops:number[], height:number, end:boolean, selected:number) {
  if (selected>=0 && selected<tops.length) {
    return {prev:selected-1,next:selected+1<tops.length?selected+1:-1};
  }
  if (end) return {prev:tops.length-1,next:-1};
  const anchor=Math.min(80,height/4);
  return {prev:tops.findLastIndex(top=>top<anchor-2),next:tops.findIndex(top=>top>anchor+2)};
}
