import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const OUT='/home/sandbox/shots'; fs.mkdirSync(OUT,{recursive:true});
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const errors=[];
const page=await browser.newPage();
await page.setViewport({width:1440,height:900,deviceScaleFactor:2});
page.on('pageerror',e=>errors.push('PAGEERROR '+e.message));
page.on('console',m=>{if(m.type()==='error')errors.push('CONSOLE '+m.text());});
await page.goto('http://localhost:3000',{waitUntil:'networkidle2'});
await sleep(900);
await page.click('.tab[data-view="shift"]'); await sleep(700);
if(await page.$('#openingCash')){
  await page.evaluate(()=>{document.querySelector('#openingCash').value='500';});
  await (await page.$('#openShiftBtn')).click(); await sleep(1000);
}
await page.click('.tab[data-view="sale"]'); await sleep(500);
const add=async(q)=>{
  await page.click('#searchInput');
  await page.evaluate(()=>{document.querySelector('#searchInput').value='';});
  await page.type('#searchInput',q,{delay:8}); await sleep(400);
  await page.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();});
  await sleep(250);
};
const payCash=async()=>{
  await page.evaluate(()=>{document.querySelector('.pay[data-pay="cash"]').click();}); await sleep(600);
  await page.evaluate(()=>{const b=document.querySelector('#confirmCash'); if(b) b.click();}); await sleep(1200);
  await page.evaluate(()=>{const c=document.querySelector('.modal-backdrop [data-close]'); if(c) c.click();}); await sleep(500);
};
for (const batch of [['أرز','لبن'],['سكر'],['جبنة رومي','شطة']]) {
  for (const q of batch) await add(q);
  await payCash();
}
for (const q of ['أرز','لبن','جبنة رومي','سكر','شطة']) await add(q);
await page.evaluate(()=>document.querySelector('#searchInput').blur());
await sleep(3200);
for(const t of ['light','dark']){
  await page.evaluate(x=>{document.documentElement.dataset.theme=x},t); await sleep(350);
  await page.screenshot({path:`${OUT}/s-${t}.png`});
}
await page.evaluate(()=>{document.documentElement.dataset.theme='light'}); await sleep(200);
await page.click('#searchInput'); await page.type('#searchInput','جبنة',{delay:15}); await sleep(700);
await page.screenshot({path:`${OUT}/s-search.png`});
await page.close();
const t1=await browser.newPage();
await t1.setViewport({width:768,height:1024,deviceScaleFactor:2});
await t1.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1000);
const addT=async(q)=>{ await t1.click('#searchInput'); await t1.evaluate(()=>{document.querySelector('#searchInput').value='';}); await t1.type('#searchInput',q,{delay:8}); await sleep(420); await t1.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(260); };
for (const q of ['أرز','لبن','جبنة رومي','سكر']) await addT(q);
await t1.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(3200);
for(const t of ['light','dark']){
  await t1.evaluate(x=>{document.documentElement.dataset.theme=x},t); await sleep(300);
  await t1.screenshot({path:`${OUT}/s-tab-${t}.png`});
}
await t1.close();
console.log(JSON.stringify({errors:errors.slice(0,8)}));
await browser.close();
