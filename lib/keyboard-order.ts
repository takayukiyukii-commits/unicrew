export function orderPreview<T>(rows:readonly T[],from:number,to:number):readonly T[]{
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||from>=rows.length||to<0||to>=rows.length||from===to)return rows;
  const result=rows.slice();
  result.splice(to,0,...result.splice(from,1));
  return result;
}
