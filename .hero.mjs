import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const p=await b.newPage();
await p.setViewport({width:1440,height:900,deviceScaleFactor:2});
await p.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1200);
await p.click('.tab[data-view="shift"]'); await sleep(600);
if(await p.$('#openingCash')){ await p.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await p.$('#openShiftBtn')).click(); await sleep(900); }
await p.click('.tab[data-view="sale"]'); await sleep(400);
const add=async(q)=>{ await p.click('#searchInput'); await p.evaluate(()=>{document.querySelector('#searchInput').value='';}); await p.type('#searchInput',q,{delay:8}); await sleep(400); await p.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(250); };
for(const q of ['أرز','لبن','جبنة رومي','سكر','شطة']) await add(q);
await p.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(3200);
await p.evaluate(()=>{document.documentElement.dataset.theme='light'});
await p.screenshot({path:'/home/sandbox/repo/public/landing-shot.png'});
await p.click('.tab[data-view="report"]'); await sleep(1200);
await p.screenshot({path:'/home/sandbox/repo/public/landing-report.png'});
await b.close(); console.log('done');
