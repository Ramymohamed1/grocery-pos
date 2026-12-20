import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const p=await b.newPage(); const errs=[];
p.on('pageerror',e=>errs.push(e.message));
await p.setViewport({width:1440,height:900,deviceScaleFactor:1.5});
await p.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1300);
await p.click('.tab[data-view="shift"]'); await sleep(700);
if(await p.$('#openingCash')){ await p.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await p.$('#openShiftBtn')).click(); await sleep(1000); }
await p.click('.tab[data-view="sale"]'); await sleep(500);
const add=async(q)=>{ await p.click('#searchInput'); await p.evaluate(()=>{document.querySelector('#searchInput').value='';}); await p.type('#searchInput',q,{delay:8}); await sleep(400); await p.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(240); };
for(const q of ['أرز','لبن','جبنة رومي','سكر']) await add(q);
await p.evaluate(()=>{const rows=document.querySelectorAll('.cart-row'); if(rows[1]) rows[1].click();});
await p.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(2600);
await p.screenshot({path:'/downloads/ink-sale.png'});
await p.evaluate(()=>{document.querySelector('.pay[data-pay="cash"]').click();}); await sleep(600);
await p.evaluate(()=>{const b=document.querySelector('#confirmCash'); if(b) b.click();}); await sleep(1900);
await p.screenshot({path:'/downloads/ink-receipt.png'});
await p.evaluate(()=>{const c=document.querySelector('.modal-backdrop [data-close]'); if(c) c.click();}); await sleep(600);
for (const [v,sel] of [['products','.tab[data-view="products"]'],['report','.tab[data-view="report"]'],['shift','.tab[data-view="shift"]']]) {
  await p.click(sel); await sleep(1400);
  await p.screenshot({path:`/downloads/ink-${v}.png`});
}
console.log(JSON.stringify({errs:errs.slice(0,5)}));
await b.close();
