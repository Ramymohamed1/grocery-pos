import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const OUT='/home/sandbox/shots'; fs.mkdirSync(OUT,{recursive:true});
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const errors=[];
async function ctx(w,h,dsf){
  const page=await browser.newPage();
  await page.setViewport({width:w,height:h,deviceScaleFactor:dsf});
  page.on('pageerror',e=>errors.push('PAGEERROR '+e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push('CONSOLE '+m.text());});
  await page.goto('http://localhost:3000',{waitUntil:'networkidle2'});
  await sleep(900);
  await page.click('.tab[data-view="shift"]'); await sleep(600);
  const b=await page.$('#openingCash');
  if(b){ await page.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await page.$('#openShiftBtn')).click(); await sleep(900); }
  await page.click('.tab[data-view="sale"]'); await sleep(500);
  return page;
}
const add=async(page,q)=>{
  await page.click('#searchInput');
  await page.evaluate(()=>{document.querySelector('#searchInput').value='';});
  await page.type('#searchInput',q,{delay:10}); await sleep(420);
  await page.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();});
  await sleep(280);
};
// desktop
const page=await ctx(1440,900,2);
for(const q of ['أرز','لبن','جبنة رومي','سكر','شطة']) await add(page,q);
await page.evaluate(()=>document.querySelector('#searchInput').blur());
await sleep(400);
for(const t of ['light','dark']){
  await page.evaluate(x=>{document.documentElement.dataset.theme=x},t); await sleep(300);
  await page.screenshot({path:`${OUT}/d-${t}.png`});
}
// search overlay state (light)
await page.evaluate(()=>{document.documentElement.dataset.theme='light'});
await page.click('#searchInput'); await page.type('#searchInput','جبنة',{delay:15}); await sleep(600);
await page.screenshot({path:`${OUT}/d-search.png`});
await page.close();
// tablet portrait 768x1024
const t1=await ctx(768,1024,2);
for(const q of ['أرز','لبن','جبنة رومي']) await add(t1,q);
await t1.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(400);
for(const t of ['light','dark']){
  await t1.evaluate(x=>{document.documentElement.dataset.theme=x},t); await sleep(300);
  await t1.screenshot({path:`${OUT}/t-${t}.png`});
}
await t1.close();
console.log(JSON.stringify({errors:errors.slice(0,8)}));
await browser.close();
