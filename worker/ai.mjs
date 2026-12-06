export async function modelJson(env,system,input,maxTokens) {
  if (!env.AI || !env.AI_MODEL) return null;
  try {
    const result=await env.AI.run(env.AI_MODEL,{messages:[
      {role:'system',content:system},
      {role:'user',content:JSON.stringify(input)}
    ],max_tokens:maxTokens,temperature:0});
    const response=result?.response;
    if (typeof response!=='string') return response ?? null;
    const fenced=response.trim().match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i);
    return JSON.parse(fenced ? fenced[1] : response);
  } catch (error) {
    console.warn('Using rules after AI response error',error.constructor.name);
    return null;
  }
}
export async function careOrder(env,kind,records) {
  const labels=[...new Set(records.flatMap(row=>Object.keys(JSON.parse(row.facts))))];
  const result=await modelJson(env,
    'Return JSON {"order":["label"]} with a readable order of the supplied care labels for a pet hotel report. Use the exact labels, once each. Return only JSON.',
    {kind,labels},150);
  const selected=Array.isArray(result?.order)?result.order.filter(label=>labels.includes(label)):[];
  return [...new Set([...selected,...labels])];
}
