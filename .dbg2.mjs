import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar']});
const p=await b.newPage();
await p.setViewport({width:390,height:844,deviceScaleFactor:2});
await p.goto('http://localhost:3000/landing/v2.html',{waitUntil:'networkidle2'});
await p.evaluate(()=>document.fonts.ready); await sleep(700);
const r=await p.evaluate(()=>{
  const g=(sel)=>{const e=document.querySelector(sel); if(!e) return null; const b=e.getBoundingClientRect(); const cs=getComputedStyle(e);
    return {sel, l:Math.round(b.left), r:Math.round(b.right), w:Math.round(b.width), pad:cs.paddingLeft+'/'+cs.paddingRight, mar:cs.marginLeft+'/'+cs.marginRight, dir:cs.direction, tr:cs.transform};};
  return {body:(()=>{const b=document.body.getBoundingClientRect();return [b.left,b.right,b.width];})(),
   html:(()=>{const b=document.documentElement.getBoundingClientRect();return [b.left,b.right,b.width];})(),
   els:['.lp-head-in','.lp-wrap','.v2-hero','.v2-title','.v2-shot','.v2-shot picture','.v2-shot img','.v2-bar','.v2-facts','.v2-buy','.v2-price'].map(g)};
});
console.log(JSON.stringify(r,null,1));
await b.close();
