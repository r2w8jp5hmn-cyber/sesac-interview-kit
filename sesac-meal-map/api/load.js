'use strict';
// This preview never opens a Neon connection or includes the class roster.
// Forward only the public fields required to render the map and its menu.
const fallback = require('../lib/preview-fallback.json');
module.exports = async function handler(req,res){
  if (req.method !== 'GET') return res.status(405).end();
  const version = String(req.query && req.query.v || '').slice(0,60);
  res.setHeader('Cache-Control','no-store');
  try {
    const url = new URL('https://sesac-meal-map.vercel.app/api/load');
    if (version && version !== fallback.v) url.searchParams.set('v',version);
    const r = await fetch(url,{signal: AbortSignal.timeout(4200),redirect:'error'});
    if (!r.ok) throw new Error('snapshot unavailable');
    const d=await r.json();
    if (d.same && version) return res.json({v:d.v,same:true});
    if (!d.campus||!Array.isArray(d.m)||!d.m.length) throw new Error('missing map data');
    const dyn={};
    for (const [id,x] of Object.entries(d.dyn||{})){
      dyn[id]={hr:x.hr,mn:x.mn,rt:x.rt,rc:x.rc};
    }
    return res.json({campus:d.campus,cats:d.cats,m:d.m,dyn,v:d.v});
  }catch(e){
    if(version) return res.json({same:true,v:version});
    return res.json(fallback);
  }
};
