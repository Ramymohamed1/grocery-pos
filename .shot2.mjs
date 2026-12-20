import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const OUT='/home/sandbox/shots'; fs.mkdirSync(OUT,{recursive:true});
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar','--force-device-scale-factor=1.5']});
const errors=[];
async function shoot(w,h,tag){
  const page=await browser.newPage();
  await page.setViewport({width:w,height:h,deviceScaleFactor:1});
  page.on('pageerror',e=>errors.push('PAGEERROR '+e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push('CONSOLE '+m.text());});
  await page.goto('http://localhost:3000',{waitUntil:'networkidle2'});
  await page.evaluate(()=>{try{localStorage.removeItem('pos-theme')}catch(e){}});
  await sleep(900);
  // open shift if closed
  const closed=await page.evaluate(()=>!!document.querySelector('#openingCash')||document.body.innerText.includes('افتح الوردية'));
  await page.click('.tab[data-view="shift"]'); await sleep(600);
  const hasOpen=await page.$('#openingCash');
  if(hasOpen){
    await page.evaluate(()=>{const e=document.querySelector('#openingCash'); if(e) e.value='500';});
    const b=await page.$('#openShiftBtn'); if(b){await b.click(); await sleep(900);}
  }
  await page.click('.tab[data-view="sale"]'); await sleep(500);
  const add=async(q)=>{
    await page.click('#searchInput');
    await page.evaluate(()=>{document.querySelector('#searchInput').value='';});
    await page.type('#searchInput',q,{delay:10}); await sleep(450);
    await page.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();});
    await sleep(300);
  };
  for(const q of ['أرز','لبن','جبنة رومي','سكر','شطة']) await add(q);
  await page.evaluate(()=>document.querySelector('#searchInput').blur());
  await sleep(500);
  for(const theme of ['light','dark']){
    await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);
    await sleep(350);
    await page.screenshot({path:`${OUT}/${tag}-sale-${theme}.png`});
  }
  await page.close();
}
await shoot(1440,900,'desk');
await shoot(1024,768,'tab');
console.log(JSON.stringify({errors:errors.slice(0,8)}));
await browser.close();
