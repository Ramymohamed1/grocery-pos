import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const OUT='/home/sandbox/shots';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const t1=await browser.newPage();
await t1.setViewport({width:768,height:1024,deviceScaleFactor:2});
await t1.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1200);
const addT=async(q)=>{ await t1.click('#searchInput'); await t1.evaluate(()=>{document.querySelector('#searchInput').value='';}); await t1.type('#searchInput',q,{delay:8}); await sleep(420); await t1.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(260); };
for (const q of ['أرز','لبن','جبنة رومي','سكر']) await addT(q);
await t1.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(3200);
for(const t of ['light','dark']){
  await t1.evaluate(x=>{document.documentElement.dataset.theme=x},t); await sleep(300);
  await t1.screenshot({path:`${OUT}/s-tab-${t}.png`});
}
await browser.close(); console.log('ok');
