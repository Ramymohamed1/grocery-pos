import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const p=await b.newPage();
await p.setViewport({width:390,height:844,deviceScaleFactor:2,isMobile:true,hasTouch:true});
await p.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1400);
await p.evaluate(()=>{ const t=document.querySelector('.tab[data-view="shift"]'); if(t) t.click(); }); await sleep(600);
if(await p.$('#openingCash')){ await p.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await p.$('#openShiftBtn')).click(); await sleep(900); }
await p.evaluate(()=>{ const t=document.querySelector('.tab[data-view="sale"]'); if(t) t.click(); }); await sleep(500);
const add=async(q)=>{ await p.click('#searchInput'); await p.evaluate(()=>{document.querySelector('#searchInput').value='';}); await p.type('#searchInput',q,{delay:10}); await sleep(450); await p.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(300); };
for(const q of ['أرز','لبن','جبنة رومي']) await add(q);
await p.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(3000);
await p.screenshot({path:'/home/sandbox/repo/public/landing-shot-mobile.png'});
await b.close(); console.log('ok');
