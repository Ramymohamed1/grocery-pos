import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const p=await b.newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error')errs.push('C:'+m.text());});
await p.setViewport({width:1440,height:900,deviceScaleFactor:2});
await p.goto('http://localhost:3000',{waitUntil:'networkidle2'}); await sleep(1200);
await p.click('.tab[data-view="shift"]'); await sleep(700);
if(await p.$('#openingCash')){ await p.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await p.$('#openShiftBtn')).click(); await sleep(1000); }
await p.click('.tab[data-view="sale"]'); await sleep(500);
const add=async(q)=>{ await p.click('#searchInput'); await p.evaluate(()=>{document.querySelector('#searchInput').value='';}); await p.type('#searchInput',q,{delay:8}); await sleep(420); await p.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(260); };
for(const q of ['أرز','لبن','جبنة رومي']) await add(q);
await p.evaluate(()=>{document.querySelector('.pay[data-pay="cash"]').click();}); await sleep(700);
await p.evaluate(()=>{const b=document.querySelector('#confirmCash'); if(b) b.click();}); await sleep(2000);
await p.screenshot({path:'/downloads/receipt-screen.png'});
// PDFs
const html=await p.evaluate(()=>document.querySelector('.receipt-slip .receipt').outerHTML);
for(const mode of ['thermal','a4']){
  await p.evaluate((h,m)=>{
    document.getElementById('printThermal').media = m==='a4' ? 'not all':'print';
    document.getElementById('printA4').media = m==='a4' ? 'print':'not all';
    document.getElementById('printArea').innerHTML = h.replace('class="receipt"','class="receipt'+(m==='a4'?' receipt-a4':'')+'"');
  }, html, mode);
  await p.emulateMediaType('print');
  await sleep(500);
  await p.pdf({path:`/downloads/receipt-${mode}.pdf`, printBackground:true, preferCSSPageSize:true});
  await p.emulateMediaType(null);
}
console.log(JSON.stringify({errs:errs.slice(0,5)}));
await b.close();
